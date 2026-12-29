pragma solidity ^0.8.8;

import {Test} from "forge-std/Test.sol";
import "../../../contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol";
import {DisputeWindowSeeding} from "../harness/DisputeWindowSeeding.sol";
import {InboundSeeding} from "../harness/InboundSeeding.sol";
import {CanonicalMutations} from "../harness/CanonicalMutations.sol";
import {
    ErrorNonCanonicalEncoding,
    ErrorDisputeThrottled
} from "../../../contracts/V1/StateChannelDiamondProxy/Errors.sol";

contract DisputeWindowAdmissionHarness is DisputeManagerFacet, DisputeWindowSeeding, InboundSeeding {
    constructor() {
        evidenceTime = 10;
        utilityFacetAddress = address(new UtilityFacet());
    }

    function seedChannel(bytes32 channelId, address disputer, address other) external {
        stateSnapshots[channelId].snapshotData.participants.push(disputer);
        stateSnapshots[channelId].snapshotData.participants.push(other);
    }

    function seedWindow(bytes32 channelId, bytes32 forkId, uint256 created, bool populated, bool finalized) external {
        DisputeWindow storage window = _seedDisputeWindow(channelId, forkId, created, created);
        if (populated) {
            window.evidence.disputeCommitments.push(keccak256("prior commitment"));
            window.evidence.isKilled.push(false);
        }
        if (finalized) window.reducedResult.forkId = keccak256("reduced fork");
    }

    /// marks the window's commitment `index` killed and slashes nobody
    function kill(bytes32 channelId, bytes32 forkId, uint256 index) external {
        disputeData[channelId].disputeWindowMap[forkId].evidence.isKilled[index] = true;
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
    bytes32 internal constant OTHER_FORK = keccak256("other fork");
    bytes32 internal constant THIRD_FORK = keccak256("third fork");
    uint256 internal constant KEY = 12345;
    uint256 internal constant OTHER_KEY = 67890;
    address internal constant CHARLIE = address(0xC4A511E);
    address internal constant DAVE = address(0xDA7E);
    address internal disputer;
    uint256 internal disputerKey = KEY;
    bytes32 internal inboundHead;
    uint256 internal inboundHeight;
    // the slashes the built dispute lists
    address[] internal claimedSlashes;

    function setUp() public {
        vm.warp(100);
        disputer = vm.addr(KEY);
        target = new DisputeWindowAdmissionHarness();
        target.seedChannel(CHANNEL, disputer, vm.addr(OTHER_KEY));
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
        return _confirmationOn(FORK, required, withCalldata, anchorHash, anchorHeight);
    }

    function _confirmationOn(bytes32 forkId, bool required, bool withCalldata, bytes32 anchorHash, uint256 anchorHeight)
        internal
        returns (DisputeConfirmation memory confirmation, DisputeAuditingData memory auditing)
    {
        Dispute memory dispute;
        dispute.input.channelId = CHANNEL;
        dispute.input.forkId = forkId;
        dispute.input.disputer = disputer;
        dispute.input.latestInboundMessageBlockHash = anchorHash;
        dispute.input.lastInboundMessageBlockHeight = anchorHeight;
        dispute.input.requireExistingDisputeWindow = required;
        dispute.input.onChainSlashes = claimedSlashes;
        dispute.postedAuditingData = withCalldata;
        dispute.input.disputeAuditingDataHash = keccak256(abi.encode(auditing));
        confirmation.signedDispute.encodedDispute = abi.encode(dispute);
        bytes32 digest = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", keccak256(abi.encode(dispute))));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(disputerKey, digest);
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

    function _throttleOf(address account) internal view returns (uint256 throttle) {
        (,,,, throttle) = target.readAdmissionState(CHANNEL, FORK, account);
    }

    /// Uploads on `forkId`; a final upload carries the other participant's signature, so the
    /// whole on-chain threshold set has signed it.
    function _uploadOn(bytes32 forkId, bool withCalldata, bool isFinal) internal {
        (DisputeConfirmation memory confirmation, DisputeAuditingData memory auditing) =
            _confirmationOn(forkId, false, withCalldata, inboundHead, inboundHeight);
        if (isFinal) {
            bytes32 digest = keccak256(
                abi.encodePacked(
                    "\x19Ethereum Signed Message:\n32", keccak256(confirmation.signedDispute.encodedDispute)
                )
            );
            (uint8 v, bytes32 r, bytes32 s) = vm.sign(OTHER_KEY, digest);
            confirmation.signatures = new bytes[](1);
            confirmation.signatures[0] = abi.encodePacked(r, s, v);
        }
        vm.prank(disputer);
        if (withCalldata) target.uploadDisputeWithCalldata(confirmation, auditing);
        else target.uploadDispute(confirmation);
    }

    function _expectThrottled(uint256 throttleExpiry) internal {
        vm.expectRevert(
            abi.encodeWithSelector(ErrorDisputeThrottled.selector, disputer, throttleExpiry, block.timestamp)
        );
    }

    function testFuzz_finalUploadAcceptedDuringActiveCooldown(bool withCalldata) public {
        _uploadOn(OTHER_FORK, withCalldata, false);
        assertEq(_throttleOf(disputer), 110, "non-final upload starts the cooldown");
        vm.warp(105);
        _uploadOn(FORK, withCalldata, true);
        (uint256 created,, uint256 count,,) = target.readAdmissionState(CHANNEL, FORK, disputer);
        // backdated by the evidence time: the kill period is expired at its end
        assertEq(created, 95, "final upload finalizes its window at once");
        assertEq(count, 1);
        assertEq(_throttleOf(disputer), 110, "final upload neither clears nor extends the cooldown");
    }

    function testFuzz_finalUploadStartsNoCooldown(bool withCalldata) public {
        _uploadOn(FORK, withCalldata, true);
        assertEq(_throttleOf(disputer), 0, "final upload starts no cooldown");
        _uploadOn(OTHER_FORK, withCalldata, false);
        assertEq(_throttleOf(disputer), 110, "the following non-final upload is admitted and throttles");
    }

    function testFuzz_nonFinalUploadThrottledDuringCooldown(bool withCalldata) public {
        _uploadOn(OTHER_FORK, withCalldata, false);
        vm.warp(109);
        _expectThrottled(110);
        _uploadOn(FORK, withCalldata, false);
        vm.warp(110);
        _uploadOn(FORK, withCalldata, false);
        assertEq(_throttleOf(disputer), 120, "upload at expiry is admitted and restarts the cooldown");
    }

    function testFuzz_finalUploadKeepsEarlierNonFinalCooldown(bool withCalldata) public {
        _uploadOn(OTHER_FORK, withCalldata, false);
        vm.warp(105);
        _uploadOn(FORK, withCalldata, true);
        _expectThrottled(110);
        _uploadOn(THIRD_FORK, withCalldata, false);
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

    // ---- one dispute per participant and window, also after its kill (the kill slashes nobody here) ----

    function _expectSecondUploadRefused(bool withCalldata) internal {
        bytes32 beforeState = _state();
        vm.expectRevert(abi.encodeWithSelector(ErrorDisputeAlreadyPosted.selector, FORK, disputer));
        _uploadOn(FORK, withCalldata, false);
        assertEq(_state(), beforeState, "refusal changes no admission state");
    }

    // a final dispute may follow its disputer's own upload in the window
    function testFuzz_killedDisputersFinalUploadInTheEvidencePeriodAccepted(bool withCalldata) public {
        _upload(false, withCalldata);
        target.kill(CHANNEL, FORK, 0);
        vm.warp(109);
        _uploadOn(FORK, withCalldata, true);
        (uint256 created,, uint256 count,,) = target.readAdmissionState(CHANNEL, FORK, disputer);
        assertEq(created, 109 - 10, "the evidence period is over at once");
        assertEq(count, 2, "both commitments are recorded");
    }

    function testFuzz_killedDisputersSecondUploadInTheReopenedWindowRefused(bool withCalldata) public {
        _upload(false, withCalldata);
        target.kill(CHANNEL, FORK, 0);
        // the evidence period and the throttle end together
        vm.warp(110);
        _expectSecondUploadRefused(withCalldata);
    }

    // the window reopens for a participant that did not post, and once that dispute is killed too it is still closed
    // for both
    function testFuzz_reopenedWindowTakesOneDisputeOfEachParticipant(bool withCalldata) public {
        _upload(false, withCalldata);
        target.kill(CHANNEL, FORK, 0);
        vm.warp(110);
        (disputer, disputerKey) = (vm.addr(OTHER_KEY), OTHER_KEY);
        _upload(false, withCalldata);
        (uint256 created, uint256 last, uint256 count, uint256 posted,) =
            target.readAdmissionState(CHANNEL, FORK, disputer);
        assertEq(created, 100, "the same window");
        assertEq(last, 110, "the accepted upload restarts the kill period");
        assertEq(count, 2, "the killed commitment is kept");
        assertEq(posted, 2, "both participants posted");

        target.kill(CHANNEL, FORK, 1);
        vm.warp(120);
        _expectSecondUploadRefused(withCalldata);
        (disputer, disputerKey) = (vm.addr(KEY), KEY);
        _expectSecondUploadRefused(withCalldata);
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

    // ---- claimed slashes: a subset of the on-chain set at execution ------------------------

    function _claimSlashes(address first, address second) internal {
        if (first != address(0)) claimedSlashes.push(first);
        if (second != address(0)) claimedSlashes.push(second);
    }

    function _slashOnChain(address first, address second) internal returns (address[] memory onChainSlashes) {
        onChainSlashes = new address[](2);
        onChainSlashes[0] = first;
        onChainSlashes[1] = second;
        target.slash(CHANNEL, first);
        target.slash(CHANNEL, second);
    }

    function _expectSlashClaimRefused(bool withCalldata, address[] memory onChainSlashes) internal {
        bytes32 beforeState = _state();
        vm.expectRevert(
            abi.encodeWithSelector(RaceConditionOnChainSlashes.selector, CHANNEL, claimedSlashes, onChainSlashes)
        );
        _upload(false, withCalldata);
        assertEq(_state(), beforeState, "refusal changes no admission state");
    }

    function _assertUploadCommitted(bool withCalldata) internal {
        _upload(false, withCalldata);
        (,, uint256 count,,) = target.readAdmissionState(CHANNEL, FORK, disputer);
        assertEq(count, 1);
    }

    function testFuzz_claimedSlashOnAnEmptyChainSetRefused(bool withCalldata) public {
        _claimSlashes(CHARLIE, address(0));
        _expectSlashClaimRefused(withCalldata, new address[](0));
    }

    function testFuzz_oneAbsentClaimedSlashRefused(bool withCalldata) public {
        address[] memory onChainSlashes = _slashOnChain(vm.addr(OTHER_KEY), DAVE);
        _claimSlashes(vm.addr(OTHER_KEY), CHARLIE);
        _expectSlashClaimRefused(withCalldata, onChainSlashes);
    }

    function testFuzz_claimedSlashesEqualToTheChainSetAccepted(bool withCalldata) public {
        _slashOnChain(vm.addr(OTHER_KEY), DAVE);
        _claimSlashes(DAVE, vm.addr(OTHER_KEY));
        _assertUploadCommitted(withCalldata);
    }

    function testFuzz_claimedSlashesBelowTheChainSetAccepted(bool withCalldata) public {
        _slashOnChain(vm.addr(OTHER_KEY), DAVE);
        _claimSlashes(DAVE, address(0));
        _assertUploadCommitted(withCalldata);
    }

    function testFuzz_noClaimedSlashWithChainSlashesAccepted(bool withCalldata) public {
        _slashOnChain(vm.addr(OTHER_KEY), DAVE);
        _assertUploadCommitted(withCalldata);
    }

    function testFuzz_refusedSlashClaimAcceptedOnceTheChainHoldsIt(bool withCalldata) public {
        _claimSlashes(CHARLIE, address(0));
        _expectSlashClaimRefused(withCalldata, new address[](0));
        target.slash(CHANNEL, CHARLIE);
        _assertUploadCommitted(withCalldata);
    }
}
