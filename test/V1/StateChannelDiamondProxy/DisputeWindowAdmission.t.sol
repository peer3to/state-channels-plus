pragma solidity ^0.8.8;

import {Test} from "forge-std/Test.sol";
import "../../../contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol";
import {DisputeWindowSeeding} from "../harness/DisputeWindowSeeding.sol";
import {InboundSeeding} from "../harness/InboundSeeding.sol";
import {CanonicalMutations} from "../harness/CanonicalMutations.sol";
import {
    ErrorDisputeUploadTooLarge,
    ErrorNonCanonicalEncoding,
    ErrorOmittedAuditingDataMilestoneCount
} from "../../../contracts/V1/StateChannelDiamondProxy/Errors.sol";

contract DisputeWindowAdmissionHarness is DisputeManagerFacet, DisputeWindowSeeding, InboundSeeding {
    constructor() {
        evidenceTime = 10;
        utilityFacetAddress = address(new UtilityFacet());
        maxDisputeUploadBytes = type(uint256).max;
    }

    function setMaxDisputeUploadBytes(uint256 maxBytes) external {
        maxDisputeUploadBytes = maxBytes;
    }

    function seedChannel(bytes32 channelId, address disputer, address other) external {
        stateSnapshots[channelId].snapshotData.participants.push(disputer);
        stateSnapshots[channelId].snapshotData.participants.push(other);
    }

    function seedWindow(bytes32 channelId, bytes32 forkId, uint256 created, bool populated, bool finalized) external {
        DisputeWindow storage window = _seedDisputeWindow(channelId, forkId, created, created);
        if (populated) window.evidence.disputeCommitments.push(keccak256("prior commitment"));
        if (finalized) window.reducedResult.forkId = keccak256("reduced fork");
    }

    function setInboundBoundary(bytes32 channelId, bytes32 hash) external {
        stateSnapshots[channelId].snapshotData.latestInboundMessageBlockHash = hash;
    }

    function slash(bytes32 channelId, address participant) external {
        disputeData[channelId].onChainSlashes.push(OnChainSlash({participant: participant, timestamp: block.timestamp}));
    }

    function clearSnapshotParticipants(bytes32 channelId) external {
        delete stateSnapshots[channelId].snapshotData.participants;
    }

    function finalizeWindow(bytes32 channelId, bytes32 forkId) external {
        _commitToDisputeReducedResult(
            channelId, disputeData[channelId].disputeWindowMap[forkId], keccak256("reduced fork"), block.timestamp
        );
    }

    function readAdmissionState(bytes32 channelId, bytes32 forkId, address disputer)
        external
        view
        returns (uint256, uint256, uint256, uint256, uint256)
    {
        DisputeWindow storage window = disputeData[channelId].disputeWindowMap[forkId];
        return (
            window.evidence.creationTimestamp,
            window.evidence.lastEvidenceSubmissionTimestamp,
            window.evidence.disputeCommitments.length,
            window.evidence.hasPosted.length,
            disputerThrottle[channelId][disputer]
        );
    }
}

contract DisputeWindowAdmissionTest is Test {
    DisputeWindowAdmissionHarness internal target;
    bytes32 internal constant CHANNEL = keccak256("channel");
    bytes32 internal constant FORK = keccak256("fork");
    uint256 internal constant KEY = 12345;
    address internal disputer;
    bytes32 internal inboundHead;
    uint256 internal inboundHeight;

    function setUp() public {
        vm.warp(100);
        disputer = vm.addr(KEY);
        target = new DisputeWindowAdmissionHarness();
        target.seedChannel(CHANNEL, disputer, vm.addr(67890));
    }

    function _seedJoin(bytes32 hash, bytes32 previous, address participant) internal {
        address[] memory joiners = new address[](1);
        joiners[0] = participant;
        target.seedInboundJoins(CHANNEL, hash, previous, ++inboundHeight, block.timestamp, joiners);
        inboundHead = hash;
    }

    function _confirmation(bool required, bool withCalldata, bytes32 anchorHash, uint256 anchorHeight)
        internal
        returns (DisputeConfirmation memory confirmation, DisputeAuditingData memory auditing)
    {
        return _confirmationWithMilestones(required, withCalldata, anchorHash, anchorHeight, 0);
    }

    /// `milestoneCount` milestones of one block each: the upload checks only their count
    function _confirmationWithMilestones(
        bool required,
        bool withCalldata,
        bytes32 anchorHash,
        uint256 anchorHeight,
        uint256 milestoneCount
    ) internal returns (DisputeConfirmation memory confirmation, DisputeAuditingData memory auditing) {
        Dispute memory dispute;
        dispute.input.stateProof.milestones = new MilestoneProof[](milestoneCount);
        for (uint256 i = 0; i < milestoneCount; i++) {
            dispute.input.stateProof.milestones[i].blockConfirmations = new BlockConfirmation[](1);
            dispute.input.stateProof.milestones[i].blockConfirmations[0].signedBlock.encodedBlock =
                abi.encode(keccak256(abi.encode("milestone block", i)));
        }
        dispute.input.channelId = CHANNEL;
        dispute.input.forkId = FORK;
        dispute.input.disputer = disputer;
        dispute.input.latestInboundMessageBlockHash = anchorHash;
        dispute.input.lastInboundMessageBlockHeight = anchorHeight;
        dispute.input.requireExistingDisputeWindow = required;
        dispute.postedAuditingData = withCalldata;
        dispute.input.disputeAuditingDataHash = keccak256(abi.encode(auditing));
        confirmation.signedDispute.encodedDispute = abi.encode(dispute);
        bytes32 digest = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", keccak256(abi.encode(dispute))));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(KEY, digest);
        confirmation.signedDispute.signature = abi.encodePacked(r, s, v);
    }

    function _upload(bool required, bool withCalldata) internal {
        _uploadAnchoredAt(required, withCalldata, inboundHead, inboundHeight);
    }

    function _uploadAnchoredAt(bool required, bool withCalldata, bytes32 anchorHash, uint256 anchorHeight) internal {
        (DisputeConfirmation memory confirmation, DisputeAuditingData memory auditing) =
            _confirmation(required, withCalldata, anchorHash, anchorHeight);
        vm.prank(disputer);
        if (withCalldata) target.uploadDisputeWithCalldata(confirmation, auditing);
        else target.uploadDispute(confirmation);
    }

    function test_uploadDispute_nonCanonicalEncodedDispute_reverts() public {
        (DisputeConfirmation memory confirmation,) = _confirmation(false, false, inboundHead, inboundHeight);
        confirmation.signedDispute.encodedDispute =
            bytes.concat(confirmation.signedDispute.encodedDispute, abi.encode(uint256(0)));
        vm.prank(disputer);
        vm.expectRevert(abi.encodeWithSelector(ErrorNonCanonicalEncoding.selector));
        target.uploadDispute(confirmation);
    }

    function test_uploadDisputeWithCalldata_nonCanonicalEncodedDispute_reverts() public {
        (DisputeConfirmation memory confirmation, DisputeAuditingData memory auditing) =
            _confirmation(false, true, inboundHead, inboundHeight);
        confirmation.signedDispute.encodedDispute =
            bytes.concat(confirmation.signedDispute.encodedDispute, abi.encode(uint256(0)));
        vm.prank(disputer);
        vm.expectRevert(abi.encodeWithSelector(ErrorNonCanonicalEncoding.selector));
        target.uploadDisputeWithCalldata(confirmation, auditing);
    }

    function test_uploadDispute_offsetGapEncodedDispute_reverts() public {
        (DisputeConfirmation memory confirmation,) = _confirmation(false, false, inboundHead, inboundHeight);
        confirmation.signedDispute.encodedDispute =
            CanonicalMutations.withOffsetGap(confirmation.signedDispute.encodedDispute);
        vm.prank(disputer);
        vm.expectRevert(abi.encodeWithSelector(ErrorNonCanonicalEncoding.selector));
        target.uploadDispute(confirmation);
    }

    function _uploadWithMilestones(bool withCalldata, uint256 milestoneCount) internal {
        (DisputeConfirmation memory confirmation, DisputeAuditingData memory auditing) =
            _confirmationWithMilestones(false, withCalldata, inboundHead, inboundHeight, milestoneCount);
        vm.prank(disputer);
        if (withCalldata) target.uploadDisputeWithCalldata(confirmation, auditing);
        else target.uploadDispute(confirmation);
    }

    function test_uploadDispute_omittedDataWithTwoMilestones_reverts() public {
        bytes32 beforeState = _state();
        vm.expectRevert(abi.encodeWithSelector(ErrorOmittedAuditingDataMilestoneCount.selector, FORK, 2, 1));
        _uploadWithMilestones(false, 2);
        assertEq(_state(), beforeState, "refusal changes no admission state");
    }

    function test_uploadDispute_omittedDataWithOneMilestone_accepted() public {
        _uploadWithMilestones(false, 1);
        (,, uint256 count, uint256 posted,) = target.readAdmissionState(CHANNEL, FORK, disputer);
        assertEq(count, 1, "the one-milestone omitted-data dispute is committed");
        assertEq(posted, 1);
    }

    function test_uploadDispute_omittedDataWithEmptyProof_accepted() public {
        _uploadWithMilestones(false, 0);
        (,, uint256 count,,) = target.readAdmissionState(CHANNEL, FORK, disputer);
        assertEq(count, 1, "the fork-genesis omitted-data dispute is committed");
    }

    function test_uploadDisputeWithCalldata_postedDataWithTwoMilestones_accepted() public {
        _uploadWithMilestones(true, 2);
        (,, uint256 count, uint256 posted,) = target.readAdmissionState(CHANNEL, FORK, disputer);
        assertEq(count, 1, "the posted-data dispute keeps every milestone");
        assertEq(posted, 1);
    }

    function testFuzz_encodedDisputeAboveTheUploadCapRefused(bool withCalldata) public {
        (DisputeConfirmation memory confirmation, DisputeAuditingData memory auditing) =
            _confirmation(false, withCalldata, inboundHead, inboundHeight);
        uint256 encodedBytes = confirmation.signedDispute.encodedDispute.length;
        target.setMaxDisputeUploadBytes(encodedBytes - 1);
        bytes32 beforeState = _state();

        vm.expectRevert(abi.encodeWithSelector(ErrorDisputeUploadTooLarge.selector, encodedBytes, encodedBytes - 1));
        vm.prank(disputer);
        if (withCalldata) target.uploadDisputeWithCalldata(confirmation, auditing);
        else target.uploadDispute(confirmation);

        assertEq(_state(), beforeState, "refusal changes no admission state");
    }

    function testFuzz_encodedDisputeAtTheUploadCapAccepted(bool withCalldata) public {
        (DisputeConfirmation memory confirmation, DisputeAuditingData memory auditing) =
            _confirmation(false, withCalldata, inboundHead, inboundHeight);
        target.setMaxDisputeUploadBytes(confirmation.signedDispute.encodedDispute.length);

        vm.prank(disputer);
        if (withCalldata) target.uploadDisputeWithCalldata(confirmation, auditing);
        else target.uploadDispute(confirmation);

        (,, uint256 count, uint256 posted,) = target.readAdmissionState(CHANNEL, FORK, disputer);
        assertEq(count, 1, "the dispute at the cap is committed");
        assertEq(posted, 1);
    }

    function _state() internal view returns (bytes32) {
        (uint256 created, uint256 last, uint256 count, uint256 posted, uint256 throttle) =
            target.readAdmissionState(CHANNEL, FORK, disputer);
        return keccak256(abi.encode(created, last, count, posted, throttle));
    }

    function _refused(bool withCalldata) internal {
        bytes32 beforeState = _state();
        vm.expectRevert(abi.encodeWithSelector(RaceConditionDisputeWindowNotOpen.selector, CHANNEL, FORK));
        _upload(true, withCalldata);
        assertEq(_state(), beforeState, "refusal changes no admission state");
    }

    function testFuzz_trueAbsentWindowRefused(bool withCalldata) public {
        _refused(withCalldata);
    }

    function testFuzz_trueWindowInAnotherForkRefused(bool withCalldata) public {
        target.seedWindow(CHANNEL, keccak256("other fork"), 100, true, false);
        _refused(withCalldata);
    }

    function testFuzz_trueWindowInAnotherChannelRefused(bool withCalldata) public {
        target.seedWindow(keccak256("other channel"), FORK, 100, true, false);
        _refused(withCalldata);
    }

    function testFuzz_trueBeforeDeadlineAccepted(bool withCalldata, bool populated) public {
        target.seedWindow(CHANNEL, FORK, 100, populated, false);
        vm.warp(109);
        _upload(true, withCalldata);
        (uint256 created, uint256 last, uint256 count, uint256 posted,) =
            target.readAdmissionState(CHANNEL, FORK, disputer);
        assertEq(created, 100);
        assertEq(last, 109);
        assertEq(count, populated ? 2 : 1);
        assertEq(posted, 1);
    }

    function testFuzz_trueAtDeadlineRefused(bool withCalldata, bool populated) public {
        target.seedWindow(CHANNEL, FORK, 100, populated, false);
        vm.warp(110);
        _refused(withCalldata);
    }

    function testFuzz_trueAfterDeadlineRefused(bool withCalldata, bool populated) public {
        target.seedWindow(CHANNEL, FORK, 100, populated, false);
        vm.warp(111);
        _refused(withCalldata);
    }

    function testFuzz_trueFinalizedWindowRefused(bool withCalldata) public {
        _upload(false, withCalldata);
        vm.warp(111);
        target.finalizeWindow(CHANNEL, FORK);
        _refused(withCalldata);
    }

    function testFuzz_falseAbsentWindowKeepsAdmission(bool withCalldata) public {
        _upload(false, withCalldata);
        (uint256 created,, uint256 count,,) = target.readAdmissionState(CHANNEL, FORK, disputer);
        assertEq(created, 100);
        assertEq(count, 1);
    }

    function testFuzz_falseFullyKilledExpiredWindowKeepsAdmission(bool withCalldata) public {
        target.seedWindow(CHANNEL, FORK, 100, false, false);
        vm.warp(111);
        _upload(false, withCalldata);
        (uint256 created, uint256 last, uint256 count,,) = target.readAdmissionState(CHANNEL, FORK, disputer);
        assertEq(created, 100);
        assertEq(last, 111);
        assertEq(count, 1);
    }

    function testFuzz_currentSnapshotParticipantWithOldJoinCanUpload(bool withCalldata) public {
        _seedJoin(keccak256("old"), bytes32(0), disputer);
        _seedJoin(keccak256("boundary"), keccak256("old"), vm.addr(67890));
        target.setInboundBoundary(CHANNEL, keccak256("boundary"));
        _upload(false, withCalldata);
    }

    function testFuzz_joinAtLatestInboundHeadCanUpload(bool withCalldata) public {
        target.clearSnapshotParticipants(CHANNEL);
        _seedJoin(keccak256("boundary"), bytes32(0), vm.addr(67890));
        target.setInboundBoundary(CHANNEL, keccak256("boundary"));
        _seedJoin(keccak256("head"), keccak256("boundary"), disputer);
        _upload(false, withCalldata);
    }

    function testFuzz_joinInsideInboundIntervalCanUpload(bool withCalldata) public {
        target.clearSnapshotParticipants(CHANNEL);
        _seedJoin(keccak256("boundary"), bytes32(0), vm.addr(67890));
        target.setInboundBoundary(CHANNEL, keccak256("boundary"));
        _seedJoin(keccak256("middle"), keccak256("boundary"), disputer);
        _seedJoin(keccak256("head"), keccak256("middle"), vm.addr(98765));
        _upload(false, withCalldata);
    }

    function testFuzz_joinAtConsumedBoundaryCannotUpload(bool withCalldata) public {
        target.clearSnapshotParticipants(CHANNEL);
        _seedJoin(keccak256("boundary"), bytes32(0), disputer);
        target.setInboundBoundary(CHANNEL, keccak256("boundary"));
        vm.expectRevert(abi.encodeWithSelector(ErrorCantParticipateInDispute.selector, CHANNEL, disputer));
        _upload(false, withCalldata);
    }

    function testFuzz_olderNonparticipantCannotUpload(bool withCalldata) public {
        target.clearSnapshotParticipants(CHANNEL);
        _seedJoin(keccak256("old"), bytes32(0), disputer);
        _seedJoin(keccak256("boundary"), keccak256("old"), vm.addr(67890));
        target.setInboundBoundary(CHANNEL, keccak256("boundary"));
        vm.expectRevert(abi.encodeWithSelector(ErrorCantParticipateInDispute.selector, CHANNEL, disputer));
        _upload(false, withCalldata);
    }

    function testFuzz_slashedSnapshotParticipantCannotUpload(bool withCalldata) public {
        target.slash(CHANNEL, disputer);
        vm.expectRevert(abi.encodeWithSelector(ErrorCantParticipateInDispute.selector, CHANNEL, disputer));
        _upload(false, withCalldata);
    }

    function testFuzz_slashedPendingJoinCannotUpload(bool withCalldata) public {
        target.clearSnapshotParticipants(CHANNEL);
        _seedJoin(keccak256("head"), bytes32(0), disputer);
        target.slash(CHANNEL, disputer);
        vm.expectRevert(abi.encodeWithSelector(ErrorCantParticipateInDispute.selector, CHANNEL, disputer));
        _upload(false, withCalldata);
    }

    function testFuzz_anchorBelowInboundHeadRefused(bool withCalldata) public {
        _seedJoin(keccak256("head"), keccak256("consumed"), vm.addr(67890));
        bytes32 beforeState = _state();
        vm.expectRevert(
            abi.encodeWithSelector(
                RaceConditionDisputeInboundNotLatest.selector, keccak256("head"), keccak256("consumed")
            )
        );
        _uploadAnchoredAt(false, withCalldata, keccak256("consumed"), inboundHeight - 1);
        assertEq(_state(), beforeState, "refusal changes no admission state");
    }

    function testFuzz_anchorAtInboundHeadAccepted(bool withCalldata) public {
        _seedJoin(keccak256("head"), keccak256("consumed"), vm.addr(67890));
        _uploadAnchoredAt(false, withCalldata, keccak256("head"), inboundHeight);
        (uint256 created,, uint256 count,,) = target.readAdmissionState(CHANNEL, FORK, disputer);
        assertEq(created, 100);
        assertEq(count, 1);
    }

    function testFuzz_anchorAtInboundHeadWrongHeightRefused(bool withCalldata, uint256 anchorHeight) public {
        _seedJoin(keccak256("consumed"), bytes32(0), vm.addr(67890));
        _seedJoin(keccak256("head"), keccak256("consumed"), vm.addr(98765));
        vm.assume(anchorHeight != inboundHeight);
        bytes32 beforeState = _state();
        vm.expectRevert(
            abi.encodeWithSelector(RaceConditionDisputeInboundNotLatest.selector, keccak256("head"), keccak256("head"))
        );
        _uploadAnchoredAt(false, withCalldata, keccak256("head"), anchorHeight);
        assertEq(_state(), beforeState, "refusal changes no admission state");
    }
}
