pragma solidity ^0.8.8;

import {StateProofStaging} from "../harness/StateProofStaging.sol";
import {
    ErrorMilestoneSnapshotTooLarge,
    ErrorMilestoneSnapshotsMismatch,
    RaceConditionDisputeWindowNotOpen
} from "../../../contracts/V1/StateChannelDiamondProxy/Errors.sol";
import {DisputeFraudProofType, MilestoneProof} from "../../../contracts/V1/types/ProofTypes.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/DisputeTypes.sol";

/// The milestone snapshots an upload without auditing data posts: one per milestone, each the one its milestone's first
/// block commits to unless that block is at or below the same-fork anchor or does not decode. The chain only checks and
/// emits them. Each encoded entry is bounded, also when the dispute posts its auditing data. The channel {A, B} is
/// anchored at height 5 unless a case says otherwise; A uploads, B challenges.
// test naming: test_<subject>_<scenario>
contract DisputeMilestoneSnapshotsTest is StateProofStaging {
    uint256 internal constant ABOVE_ANCHOR = ANCHOR_HEIGHT + 1;
    /// a whole number of words, so an encoding can be exactly at it
    uint256 internal constant SNAPSHOT_BOUND = 3_072;

    function setUp() public {
        _stageGenesisChannel();
        _seedAnchor(ANCHOR_HEIGHT);
    }

    // ---- the posted snapshots ----

    function test_event_carriesThePostedSnapshotsInMilestoneOrder() public {
        (Dispute memory dispute, StateSnapshot[] memory snapshots) = _threeHops();

        vm.recordLogs();
        _upload(dispute, snapshots);

        assertEq(
            abi.encode(_emittedSnapshots(vm.getRecordedLogs())),
            abi.encode(snapshots),
            "the event carries the array as posted"
        );
    }

    function test_event_carriesNoSnapshotForADisputeWithoutMilestones() public {
        harness.seedSnapshot(CHANNEL, genesis);
        Dispute memory dispute = _disputeBy(alice, new MilestoneProof[](0));

        vm.recordLogs();
        _upload(dispute, new StateSnapshot[](0));

        assertEq(_emittedSnapshots(vm.getRecordedLogs()).length, 0);
    }

    // ---- one snapshot per milestone ----

    function test_length_missingSnapshotReverts() public {
        (Dispute memory dispute, StateSnapshot[] memory snapshots) = _threeHops();

        _expectUploadReverts(dispute, _entries(snapshots[0], snapshots[1]), 3);
    }

    function test_length_noSnapshotsReverts() public {
        (Dispute memory dispute,) = _threeHops();

        _expectUploadReverts(dispute, new StateSnapshot[](0), 3);
    }

    function test_length_extraSnapshotReverts() public {
        StateSnapshot memory snapshot = _snapshot(10, genesisData.participants);
        Dispute memory dispute = _disputeBy(alice, _one(_hopRun(snapshot, 1, _signers(ALICE_KEY, BOB_KEY))));

        _expectUploadReverts(dispute, _entries(snapshot, snapshot), 1);
    }

    function test_length_snapshotOfADisputeWithoutMilestonesReverts() public {
        Dispute memory dispute = _disputeBy(alice, new MilestoneProof[](0));

        _expectUploadReverts(dispute, _entries(genesis), 0);
    }

    // ---- the snapshot its first block commits to ----

    function test_mismatch_firstSnapshotReverts() public {
        _expectMismatchReverts(0);
    }

    function test_mismatch_middleSnapshotReverts() public {
        _expectMismatchReverts(1);
    }

    function test_mismatch_lastSnapshotReverts() public {
        _expectMismatchReverts(2);
    }

    function test_mismatch_swappedSnapshotsRevert() public {
        (Dispute memory dispute, StateSnapshot[] memory snapshots) = _threeHops();

        _expectUploadReverts(dispute, _entries(snapshots[0], snapshots[2], snapshots[1]), 1);
    }

    function test_mismatch_snapshotOfALaterBlockOfTheMilestoneReverts() public {
        StateSnapshot memory snapshot = _snapshot(10, genesisData.participants);
        // blocks 10 and 11: the entry is block 11's snapshot
        Dispute memory dispute = _disputeBy(alice, _one(_hopRun(snapshot, 2, _signers(ALICE_KEY, BOB_KEY))));

        _expectUploadReverts(dispute, _entries(_snapshot(11, genesisData.participants)), 0);
    }

    function test_mismatch_snapshotOfAFirstBlockOfAnotherChannelReverts() public {
        Block memory foreign = _foreignFirstBlock(keccak256("other channel"), forkId);
        (Dispute memory dispute, StateSnapshot[] memory posted) = _secondMilestone(abi.encode(foreign));

        // the foreign block commits `_unrelated()`; the entry is another snapshot
        _expectUploadReverts(dispute, _entries(posted[0], _snapshot(778, genesisData.participants)), 1);
    }

    // ---- the same-fork anchor ----

    function test_anchor_firstBlockOneAboveTheAnchorIsChecked() public {
        Dispute memory dispute =
            _disputeBy(alice, _one(_run(ABOVE_ANCHOR, 2, keccak256("block 5"), _signers(ALICE_KEY, BOB_KEY))));

        _expectUploadReverts(dispute, _entries(_unrelated()), 0);
    }

    function test_anchor_entryOfTheMilestoneStartingAtTheAnchorIsIgnored() public {
        Dispute memory dispute =
            _disputeBy(alice, _one(_run(ANCHOR_HEIGHT, 3, keccak256("block 4"), _signers(ALICE_KEY))));

        _upload(dispute, _entries(_unrelated()));

        assertTrue(harness.isCommitted(dispute));
    }

    function test_anchor_entryOfTheRunHoldingTheAnchorIsIgnored() public {
        Dispute memory dispute =
            _disputeBy(alice, _one(_run(ANCHOR_HEIGHT - 1, 3, keccak256("block 3"), _signers(ALICE_KEY))));

        _upload(dispute, _entries(_unrelated()));

        assertTrue(harness.isCommitted(dispute));
    }

    function test_anchor_entryBelowTheAnchorIsIgnoredAndTheNextIsChecked() public {
        (Dispute memory dispute, StateSnapshot[] memory snapshots) = _belowAndAboveAnchor();

        _upload(dispute, _entries(_unrelated(), snapshots[1]));

        assertTrue(harness.isCommitted(dispute));
    }

    function test_anchor_mismatchAfterAnEntryBelowTheAnchorReverts() public {
        (Dispute memory dispute, StateSnapshot[] memory snapshots) = _belowAndAboveAnchor();

        _expectUploadReverts(dispute, _entries(snapshots[0], _unrelated()), 1);
    }

    function test_anchor_genesisSnapshotIsNoAnchorForBlockZero() public {
        harness.seedSnapshot(CHANNEL, genesis);
        Dispute memory dispute =
            _disputeBy(alice, _one(_genesisRun(1, genesisData.participants, _signers(ALICE_KEY, BOB_KEY))));

        _expectUploadReverts(dispute, _entries(_unrelated()), 0);
    }

    function test_anchor_blockZeroSnapshotIsAccepted() public {
        harness.seedSnapshot(CHANNEL, genesis);
        Dispute memory dispute =
            _disputeBy(alice, _one(_genesisRun(1, genesisData.participants, _signers(ALICE_KEY, BOB_KEY))));

        _upload(dispute, _entries(_snapshot(0, genesisData.participants)));

        assertTrue(harness.isCommitted(dispute));
    }

    function test_anchor_chainSnapshotOfAnotherForkIsNoAnchor() public {
        StateSnapshot memory otherFork = _snapshot(100, genesisData.participants);
        otherFork.forkId = keccak256("other fork");
        harness.seedSnapshot(CHANNEL, otherFork);
        Dispute memory dispute =
            _disputeBy(alice, _one(_run(10, 1, keccak256("block 9"), _signers(ALICE_KEY, BOB_KEY))));

        _expectUploadReverts(dispute, _entries(_unrelated()), 0);
    }

    // ---- the size of one snapshot ----

    function test_size_everySnapshotAtTheBoundLands() public {
        harness.setMaxMilestoneSnapshotBytes(SNAPSHOT_BOUND);
        (Dispute memory dispute, StateSnapshot[] memory snapshots) =
            _paddedHops(SNAPSHOT_BOUND, SNAPSHOT_BOUND, SNAPSHOT_BOUND);

        _upload(dispute, snapshots);

        assertTrue(harness.isCommitted(dispute));
    }

    function test_size_oneByteOverTheBoundReverts() public {
        harness.setMaxMilestoneSnapshotBytes(SNAPSHOT_BOUND - 1);
        (Dispute memory dispute, StateSnapshot[] memory snapshots) = _paddedHops(1_024, SNAPSHOT_BOUND, 1_024);

        _expectTooLarge(dispute, snapshots, 1, SNAPSHOT_BOUND, SNAPSHOT_BOUND - 1);
    }

    function test_size_firstSnapshotOverTheBoundReverts() public {
        harness.setMaxMilestoneSnapshotBytes(SNAPSHOT_BOUND);
        (Dispute memory dispute, StateSnapshot[] memory snapshots) = _paddedHops(SNAPSHOT_BOUND + 32, 1_024, 1_024);

        _expectTooLarge(dispute, snapshots, 0, SNAPSHOT_BOUND + 32, SNAPSHOT_BOUND);
    }

    function test_size_middleSnapshotOverTheBoundReverts() public {
        harness.setMaxMilestoneSnapshotBytes(SNAPSHOT_BOUND);
        (Dispute memory dispute, StateSnapshot[] memory snapshots) = _paddedHops(1_024, SNAPSHOT_BOUND + 32, 1_024);

        _expectTooLarge(dispute, snapshots, 1, SNAPSHOT_BOUND + 32, SNAPSHOT_BOUND);
    }

    function test_size_lastSnapshotOverTheBoundReverts() public {
        harness.setMaxMilestoneSnapshotBytes(SNAPSHOT_BOUND);
        (Dispute memory dispute, StateSnapshot[] memory snapshots) = _paddedHops(1_024, 1_024, SNAPSHOT_BOUND + 32);

        _expectTooLarge(dispute, snapshots, 2, SNAPSHOT_BOUND + 32, SNAPSHOT_BOUND);
    }

    function test_size_ignoredSnapshotBelowTheAnchorOverTheBoundReverts() public {
        harness.setMaxMilestoneSnapshotBytes(SNAPSHOT_BOUND);
        (Dispute memory dispute, StateSnapshot[] memory snapshots) = _belowAndAboveAnchor();
        _pad(snapshots[0], SNAPSHOT_BOUND + 32);

        _expectTooLarge(dispute, snapshots, 0, SNAPSHOT_BOUND + 32, SNAPSHOT_BOUND);
    }

    function test_size_postedSnapshotsAtTheBoundLand() public {
        harness.setMaxMilestoneSnapshotBytes(SNAPSHOT_BOUND);
        (Dispute memory dispute, StateSnapshot[] memory snapshots) =
            _paddedHops(SNAPSHOT_BOUND, SNAPSHOT_BOUND, SNAPSHOT_BOUND);
        DisputeAuditingData memory data = _postData(dispute, snapshots);

        _uploadPosted(dispute, data);

        assertTrue(harness.isCommitted(dispute));
    }

    function test_size_postedSnapshotOneByteOverTheBoundReverts() public {
        harness.setMaxMilestoneSnapshotBytes(SNAPSHOT_BOUND - 1);
        (Dispute memory dispute, StateSnapshot[] memory snapshots) = _paddedHops(1_024, SNAPSHOT_BOUND, 1_024);

        _expectPostedTooLarge(dispute, snapshots, 1, SNAPSHOT_BOUND, SNAPSHOT_BOUND - 1);
    }

    function test_size_postedFirstSnapshotOverTheBoundReverts() public {
        harness.setMaxMilestoneSnapshotBytes(SNAPSHOT_BOUND);
        (Dispute memory dispute, StateSnapshot[] memory snapshots) = _paddedHops(SNAPSHOT_BOUND + 32, 1_024, 1_024);

        _expectPostedTooLarge(dispute, snapshots, 0, SNAPSHOT_BOUND + 32, SNAPSHOT_BOUND);
    }

    function test_size_postedLastSnapshotOverTheBoundReverts() public {
        harness.setMaxMilestoneSnapshotBytes(SNAPSHOT_BOUND);
        (Dispute memory dispute, StateSnapshot[] memory snapshots) = _paddedHops(1_024, 1_024, SNAPSHOT_BOUND + 32);

        _expectPostedTooLarge(dispute, snapshots, 2, SNAPSHOT_BOUND + 32, SNAPSHOT_BOUND);
    }

    function test_size_postedSnapshotBelowTheAnchorOverTheBoundReverts() public {
        harness.setMaxMilestoneSnapshotBytes(SNAPSHOT_BOUND);
        (Dispute memory dispute, StateSnapshot[] memory snapshots) = _belowAndAboveAnchor();
        _pad(snapshots[0], SNAPSHOT_BOUND + 32);

        _expectPostedTooLarge(dispute, snapshots, 0, SNAPSHOT_BOUND + 32, SNAPSHOT_BOUND);
    }

    // ---- the order of the checks ----

    function test_order_aRaceErrorComesBeforeAMismatch() public {
        (Dispute memory dispute, StateSnapshot[] memory snapshots) = _threeHops();
        dispute.input.requireExistingDisputeWindow = true;
        snapshots[0] = _unrelated();
        DisputeConfirmation memory confirmation = _uploadConfirmation(dispute);

        vm.expectRevert(abi.encodeWithSelector(RaceConditionDisputeWindowNotOpen.selector, CHANNEL, forkId));
        vm.prank(alice);
        harness.uploadDispute(confirmation, snapshots);
    }

    function test_order_aSnapshotOverTheBoundComesBeforeARaceError() public {
        harness.setMaxMilestoneSnapshotBytes(SNAPSHOT_BOUND);
        (Dispute memory dispute, StateSnapshot[] memory snapshots) = _paddedHops(SNAPSHOT_BOUND + 32, 1_024, 1_024);
        dispute.input.requireExistingDisputeWindow = true;

        _expectTooLarge(dispute, snapshots, 0, SNAPSHOT_BOUND + 32, SNAPSHOT_BOUND);
    }

    // ---- the anchor moves between build and landing ----

    function test_anchorMoves_honestArrayLandsAfterTheAnchorRoseOverItsFirstMilestones() public {
        (Dispute memory dispute, StateSnapshot[] memory snapshots) = _threeHops();
        // the same fork advances to the second hop before the first upload opens the window
        harness.seedSnapshot(CHANNEL, snapshots[1]);

        _upload(dispute, snapshots);

        assertTrue(harness.isCommitted(dispute));
    }

    function test_anchorMoves_honestArrayLandsAfterTheAnchorRoseInsideItsLastRun() public {
        MilestoneProof memory run = _run(10, 5, keccak256("block 9"), _signers(ALICE_KEY, BOB_KEY));
        Dispute memory dispute = _disputeBy(alice, _one(run));
        _seedAnchor(12);

        _upload(dispute, _entries(_snapshot(10, genesisData.participants)));

        assertTrue(harness.isCommitted(dispute));
    }

    function test_anchorMoves_entryIgnoredAtBuildIsCheckedAfterTheChainLeftTheFork() public {
        Dispute memory dispute =
            _disputeBy(alice, _one(_run(ANCHOR_HEIGHT, 3, keccak256("block 4"), _signers(ALICE_KEY))));
        StateSnapshot memory successor = _snapshot(0, genesisData.participants);
        successor.forkId = keccak256("successor fork");
        harness.seedSnapshot(CHANNEL, successor);

        _expectUploadReverts(dispute, _entries(_unrelated()), 0);
    }

    function test_anchorMoves_realEntryOfTheAnchorRunLandsAfterTheChainLeftTheFork() public {
        Dispute memory dispute =
            _disputeBy(alice, _one(_run(ANCHOR_HEIGHT, 3, keccak256("block 4"), _signers(ALICE_KEY))));
        StateSnapshot memory successor = _snapshot(0, genesisData.participants);
        successor.forkId = keccak256("successor fork");
        harness.seedSnapshot(CHANNEL, successor);

        _upload(dispute, _entries(_snapshot(ANCHOR_HEIGHT, genesisData.participants)));

        assertTrue(harness.isCommitted(dispute));
    }

    // ---- milestones that bind no snapshot stay killable with the array as posted ----

    function test_unbound_undecodableLatestBlockIsKilledWithThePostedArray() public {
        (Dispute memory dispute, StateSnapshot[] memory posted) = _secondMilestone("no block");

        _upload(dispute, posted);
        _apply(dispute, DisputeFraudProofType.DisputeInvalidStateProof, _invalidBlockStep(posted, 1, 0));

        _assertKilled(dispute);
    }

    function test_unbound_undecodableFirstBlockBeforeAFinalHopIsKilledAtThatBlockWithThePostedArray() public {
        (Dispute memory dispute, StateSnapshot[] memory posted) = _undecodableBeforeAFinalHop();

        _upload(dispute, posted);
        _apply(dispute, DisputeFraudProofType.DisputeInvalidStateProof, _invalidBlockStep(posted, 1, 0));

        _assertKilled(dispute);
    }

    function test_unbound_undecodableFirstBlockBeforeAFinalHopIsKilledByItsWholeStepWithThePostedArray() public {
        (Dispute memory dispute, StateSnapshot[] memory posted) = _undecodableBeforeAFinalHop();

        _upload(dispute, posted);
        _apply(dispute, DisputeFraudProofType.DisputeInvalidStateProof, _invalidStep(posted, 1));

        _assertKilled(dispute);
    }

    function test_unbound_emptyMilestoneIsKilledWithThePostedArray() public {
        StateSnapshot memory first = _snapshot(10, genesisData.participants);
        StateSnapshot memory last = _snapshot(30, genesisData.participants);
        MilestoneProof memory empty;
        Dispute memory dispute = _disputeBy(
            alice,
            _three(
                _hopRun(first, 1, _signers(ALICE_KEY, BOB_KEY)), empty, _hopRun(last, 1, _signers(ALICE_KEY, BOB_KEY))
            )
        );
        StateSnapshot[] memory posted = _entries(first, _unrelated(), last);

        _upload(dispute, posted);
        _apply(dispute, DisputeFraudProofType.DisputeInvalidStateProof, _invalidStep(posted, 1));

        _assertKilled(dispute);
    }

    function test_unbound_firstBlockOfAnotherForkIsKilledWithThePostedArray() public {
        _assertForeignFirstBlockKilled(CHANNEL, keccak256("other fork"));
    }

    // ---- staging ----

    function _upload(Dispute memory dispute, StateSnapshot[] memory snapshots) internal {
        DisputeConfirmation memory confirmation = _uploadConfirmation(dispute);
        vm.prank(dispute.input.disputer);
        harness.uploadDispute(confirmation, snapshots);
    }

    /// the upload reverts at `mismatchIndex` and opens no window
    function _expectUploadReverts(Dispute memory dispute, StateSnapshot[] memory snapshots, uint256 mismatchIndex)
        internal
    {
        DisputeConfirmation memory confirmation = _uploadConfirmation(dispute);
        vm.expectRevert(
            abi.encodeWithSelector(
                ErrorMilestoneSnapshotsMismatch.selector,
                dispute.input.stateProof.milestones.length,
                snapshots.length,
                mismatchIndex
            )
        );
        vm.prank(dispute.input.disputer);
        harness.uploadDispute(confirmation, snapshots);
        assertEq(harness.commitmentCount(CHANNEL, forkId), 0, "no dispute is committed");
    }

    /// the upload reverts on the encoded size of the snapshot at `index` and opens no window
    function _expectTooLarge(
        Dispute memory dispute,
        StateSnapshot[] memory snapshots,
        uint256 index,
        uint256 encodedBytes,
        uint256 bound
    ) internal {
        DisputeConfirmation memory confirmation = _uploadConfirmation(dispute);
        vm.expectRevert(abi.encodeWithSelector(ErrorMilestoneSnapshotTooLarge.selector, index, encodedBytes, bound));
        vm.prank(dispute.input.disputer);
        harness.uploadDispute(confirmation, snapshots);
        assertEq(harness.commitmentCount(CHANNEL, forkId), 0, "no dispute is committed");
    }

    /// `_expectTooLarge` of an upload posting its auditing data
    function _expectPostedTooLarge(
        Dispute memory dispute,
        StateSnapshot[] memory snapshots,
        uint256 index,
        uint256 encodedBytes,
        uint256 bound
    ) internal {
        DisputeAuditingData memory data = _postData(dispute, snapshots);
        DisputeConfirmation memory confirmation = _uploadConfirmation(dispute);
        vm.expectRevert(abi.encodeWithSelector(ErrorMilestoneSnapshotTooLarge.selector, index, encodedBytes, bound));
        vm.prank(dispute.input.disputer);
        harness.uploadDisputeWithCalldata(confirmation, data);
        assertEq(harness.commitmentCount(CHANNEL, forkId), 0, "no dispute is committed");
    }

    function _uploadPosted(Dispute memory dispute, DisputeAuditingData memory data) internal {
        DisputeConfirmation memory confirmation = _uploadConfirmation(dispute);
        vm.prank(dispute.input.disputer);
        harness.uploadDisputeWithCalldata(confirmation, data);
    }

    /// `dispute` commits to posting `snapshots` with its auditing data
    function _postData(Dispute memory dispute, StateSnapshot[] memory snapshots)
        internal
        view
        returns (DisputeAuditingData memory data)
    {
        data.genesisStateSnapshotData = genesisData;
        data.milestoneSnapshots = snapshots;
        dispute.postedAuditingData = true;
        dispute.input.disputeAuditingDataHash = keccak256(abi.encode(data));
    }

    /// pads `snapshot`'s free balance data so it encodes to `encodedBytes`
    function _pad(StateSnapshot memory snapshot, uint256 encodedBytes) internal pure {
        snapshot.snapshotData.totalWithdrawals.data = new bytes(encodedBytes - abi.encode(snapshot).length);
        assertEq(abi.encode(snapshot).length, encodedBytes, "premise: the snapshot has the size under test");
    }

    /// `_threeHops` whose snapshots encode to the given sizes
    function _paddedHops(uint256 firstBytes, uint256 secondBytes, uint256 thirdBytes)
        internal
        view
        returns (Dispute memory dispute, StateSnapshot[] memory snapshots)
    {
        snapshots = _entries(
            _snapshot(10, genesisData.participants),
            _snapshot(20, genesisData.participants),
            _snapshot(30, genesisData.participants)
        );
        _pad(snapshots[0], firstBytes);
        _pad(snapshots[1], secondBytes);
        _pad(snapshots[2], thirdBytes);
        dispute = _hopsOf(snapshots);
    }

    /// the three-hop dispute with another snapshot at `index` alone
    function _expectMismatchReverts(uint256 index) internal {
        (Dispute memory dispute, StateSnapshot[] memory snapshots) = _threeHops();
        snapshots[index] = _unrelated();
        _expectUploadReverts(dispute, snapshots, index);
    }

    /// A's dispute of three hops at 10, 20 and 30 above the anchor and their snapshots
    function _threeHops() internal view returns (Dispute memory dispute, StateSnapshot[] memory snapshots) {
        snapshots = _entries(
            _snapshot(10, genesisData.participants),
            _snapshot(20, genesisData.participants),
            _snapshot(30, genesisData.participants)
        );
        dispute = _hopsOf(snapshots);
    }

    /// A's dispute of one hop per entry of the three `snapshots`
    function _hopsOf(StateSnapshot[] memory snapshots) internal view returns (Dispute memory) {
        return _disputeBy(
            alice,
            _three(
                _hopRun(snapshots[0], 1, _signers(ALICE_KEY, BOB_KEY)),
                _hopRun(snapshots[1], 1, _signers(ALICE_KEY, BOB_KEY)),
                _hopRun(snapshots[2], 1, _signers(ALICE_KEY, BOB_KEY))
            )
        );
    }

    /// A's dispute of one milestone wholly below the anchor and one hop above it, and their snapshots
    function _belowAndAboveAnchor() internal view returns (Dispute memory dispute, StateSnapshot[] memory snapshots) {
        snapshots = _entries(_snapshot(2, genesisData.participants), _snapshot(10, genesisData.participants));
        dispute = _disputeBy(
            alice,
            _two(
                _hopRun(snapshots[0], 1, _signers(ALICE_KEY, BOB_KEY)),
                _hopRun(snapshots[1], 1, _signers(ALICE_KEY, BOB_KEY))
            )
        );
    }

    /// A's dispute of a hop at 10 and a one-block milestone whose signed bytes are `encodedBlock`; the array posts the
    /// hop's snapshot and an unrelated one
    function _secondMilestone(bytes memory encodedBlock)
        internal
        view
        returns (Dispute memory dispute, StateSnapshot[] memory posted)
    {
        StateSnapshot memory first = _snapshot(10, genesisData.participants);
        MilestoneProof memory second;
        second.blockConfirmations = new BlockConfirmation[](1);
        second.blockConfirmations[0] = _blockConfirmation(encodedBlock, _signers(ALICE_KEY, BOB_KEY));
        dispute.input.channelId = CHANNEL;
        dispute.input.forkId = forkId;
        dispute.input.disputer = alice;
        dispute.input.stateProof.milestones = _two(_hopRun(first, 1, _signers(ALICE_KEY, BOB_KEY)), second);
        // what the block commits when it decodes to a block committing the posted entry
        dispute.input.latestStateSnapshotHash = keccak256(abi.encode(_unrelated()));
        posted = _entries(first, _unrelated());
    }

    /// A's dispute of a hop at 10, a milestone whose only block does not decode, and a hop at 30; the array posts the
    /// hops' snapshots and an unrelated one
    function _undecodableBeforeAFinalHop()
        internal
        view
        returns (Dispute memory dispute, StateSnapshot[] memory posted)
    {
        (dispute, posted) = _secondMilestone("no block");
        StateSnapshot memory last = _snapshot(30, genesisData.participants);
        dispute = _disputeBy(
            alice,
            _three(
                dispute.input.stateProof.milestones[0],
                dispute.input.stateProof.milestones[1],
                _hopRun(last, 1, _signers(ALICE_KEY, BOB_KEY))
            )
        );
        posted = _entries(posted[0], posted[1], last);
    }

    /// a second milestone whose first block names `channelId` and `blockForkId` and commits the posted entry lands,
    /// and the array as posted kills it
    function _assertForeignFirstBlockKilled(bytes32 channelId, bytes32 blockForkId) internal {
        (Dispute memory dispute, StateSnapshot[] memory posted) =
            _secondMilestone(abi.encode(_foreignFirstBlock(channelId, blockForkId)));

        _upload(dispute, posted);
        _apply(dispute, DisputeFraudProofType.DisputeInvalidStateProof, _invalidBlockStep(posted, 1, 0));

        _assertKilled(dispute);
    }

    /// a block at 20 that names `channelId` and `blockForkId` and commits `_unrelated()`
    function _foreignFirstBlock(bytes32 channelId, bytes32 blockForkId) internal view returns (Block memory foreign) {
        foreign = _block(20, keccak256("block 19"), keccak256(abi.encode(_unrelated())));
        foreign.transaction.header.channelId = channelId;
        foreign.transaction.header.forkId = blockForkId;
    }

    /// a snapshot no staged block commits to
    function _unrelated() internal view returns (StateSnapshot memory) {
        return _snapshot(777, genesisData.participants);
    }
}
