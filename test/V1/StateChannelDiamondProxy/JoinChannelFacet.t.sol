pragma solidity ^0.8.8;

import {Test} from "../../../lib/forge-std/src/Test.sol";
import {JoinChannelFacet} from "../../../contracts/V1/StateChannelDiamondProxy/JoinChannelFacet.sol";
import {UtilityFacet} from "../../../contracts/V1/StateChannelDiamondProxy/UtilityFacet.sol";
import {DisputeWindowSeeding} from "../harness/DisputeWindowSeeding.sol";
import {
    ErrorJoinChannelAtomicFailure,
    ErrorJoinChannelConfirmationNotThresholdSigned,
    ErrorJoinChannelInvalidSignature,
    ErrorJoinChannelParticipantAlreadyExists,
    ErrorTopUpBalanceParticipantNotFound,
    ErrorTopUpBalanceParticipantSlashed,
    RaceConditionJoinChannelForkDisputed,
    RaceConditionSnapshotForkMismatch
} from "../../../contracts/V1/StateChannelDiamondProxy/Errors.sol";
import "../../../contracts/V1/types/DataTypes.sol";

contract JoinChannelFacetHarness is JoinChannelFacet, DisputeWindowSeeding {
    /// The failure payload the stub injects. Deliberately unreachable for a
    /// real single-join batch (index 0, the joining participant), so a test can
    /// tell "bubbled unchanged" from "rebuilt by the facet".
    uint256 public constant STUB_FAILURE_INDEX = 7;
    address public constant STUB_FAILURE_PARTICIPANT = address(0xDEAD);

    bool public depositCalled;
    bool public depositShouldFail;
    address public depositedParticipant;

    constructor() {
        utilityFacetAddress = address(new UtilityFacet());
        // The facet reads the participant maximum from proxy storage now that
        // it is configuration rather than a constant. This harness stands in
        // for a constructed proxy, so it has to set what the proxy would:
        // left at zero, every join is rejected as "too many participants".
        maxChannelParticipants = 32;
    }

    function seedChannel(bytes32 channelId, bytes32 forkId, address[] memory participants, address slashedParticipant)
        external
    {
        stateSnapshots[channelId].forkId = forkId;
        stateSnapshots[channelId].snapshotData.participants = participants;
        disputeData[channelId].onChainSlashes.push(OnChainSlash(slashedParticipant, block.timestamp));
    }

    /// The channel's snapshot moves on, as a snapshot update on the same fork does.
    function advanceSnapshot(bytes32 channelId) external {
        stateSnapshots[channelId].blockHeight += 1;
    }

    /// Opens a dispute window on `forkId` the same way DisputeManagerFacet does
    /// on the first dispute, so `_isForkDisputed` reads a real non-zero
    /// evidence creation timestamp rather than a patched predicate.
    function seedDisputedFork(bytes32 channelId, bytes32 forkId) external {
        _seedDisputeWindow(channelId, forkId, block.timestamp, block.timestamp);
    }

    function setDepositShouldFail(bool shouldFail) external {
        depositShouldFail = shouldFail;
    }

    function depositAssetsComposable(JoinChannel[] memory joinChannels, bool)
        external
        returns (
            MessageBlock memory messageBlock,
            Balance memory newTotalDeposits,
            JoinChannel[] memory successfulJoins
        )
    {
        if (depositShouldFail) {
            revert ErrorJoinChannelAtomicFailure(STUB_FAILURE_INDEX, STUB_FAILURE_PARTICIPANT);
        }
        depositCalled = true;
        depositedParticipant = joinChannels[0].participant;
        successfulJoins = joinChannels;
        return (messageBlock, newTotalDeposits, successfulJoins);
    }

    /// Exposes the internal snapshot reads so the facet's storage effects can be asserted directly.
    function getStateSnapshot(bytes32 channelId) external view returns (StateSnapshot memory) {
        return _getStateSnapshot(channelId);
    }

    function getOnChainThresholdSet(bytes32 channelId) external view returns (address[] memory) {
        return _getOnChainThresholdSet(channelId);
    }

    function slash(bytes32 channelId, address participant) external {
        addOnChainSlashedParticipant(channelId, participant);
    }

    function getOnChainSlashes(bytes32 channelId) external view returns (OnChainSlash[] memory) {
        return disputeData[channelId].onChainSlashes;
    }
}

// test naming: test_<targetFunction>_<property>
contract JoinChannelFacetTest is Test {
    JoinChannelFacetHarness internal harness;

    uint256 internal constant ELIGIBLE_PK = 0xA11CE;
    uint256 internal constant SLASHED_PK = 0xB0B;
    uint256 internal constant JOINER_PK = 0xCAFE;
    bytes32 internal constant CHANNEL_ID = keccak256("join-after-slash");
    bytes32 internal constant FORK_ID = keccak256("join-after-slash-fork");
    bytes32 internal constant FIRST_SLASH_CHANNEL_ID = keccak256("join-after-first-slash");
    bytes32 internal constant THRESHOLD_CHANNEL_ID = keccak256("join-threshold-set-of-two");
    bytes32 internal constant THRESHOLD_FORK_ID = keccak256("join-threshold-set-of-two-fork");
    bytes32 internal constant DISPUTED_CHANNEL_ID = keccak256("join-onto-disputed-fork-channel");
    bytes32 internal constant DISPUTED_FORK_ID = keccak256("join-onto-disputed-fork");

    function setUp() public {
        harness = new JoinChannelFacetHarness();

        address[] memory participants = new address[](2);
        participants[0] = vm.addr(ELIGIBLE_PK);
        participants[1] = vm.addr(SLASHED_PK);
        harness.seedChannel(CHANNEL_ID, FORK_ID, participants, participants[1]);
    }

    function test_joinChannel_slashedParticipantCannotVetoLaterJoin() public {
        JoinChannel memory joinChannel = JoinChannel({
            channelId: CHANNEL_ID,
            participant: vm.addr(JOINER_PK),
            deadlineTimestamp: block.timestamp + 120,
            balance: Balance({amount: 500, data: ""})
        });
        bytes memory encodedJoinChannel = abi.encode(joinChannel);

        JoinChannelConfirmation memory confirmation;
        confirmation.signedJoinChannel = SignedJoinChannel({
            encodedJoinChannel: encodedJoinChannel, signature: _sign(JOINER_PK, encodedJoinChannel)
        });
        confirmation.signatures = new bytes[](1);
        confirmation.signatures[0] = _countersign(ELIGIBLE_PK, encodedJoinChannel);

        StateSnapshot memory snapshot = harness.getStateSnapshot(CHANNEL_ID);
        vm.prank(joinChannel.participant);
        harness.joinChannel(confirmation, keccak256(abi.encode(snapshot)), FORK_ID);

        address[] memory thresholdSet = harness.getOnChainThresholdSet(CHANNEL_ID);
        assertEq(thresholdSet.length, 1);
        assertEq(thresholdSet[0], vm.addr(ELIGIBLE_PK));
        assertTrue(harness.depositCalled());
        assertEq(harness.depositedParticipant(), joinChannel.participant);
    }

    /// The joiner was slashed and removed earlier: its old slash goes, every other one stays in time order.
    function test_joinChannel_dropsOnlyTheJoinersOldSlash() public {
        address later = address(0x1A7E);
        uint256 seededAt = harness.getOnChainSlashes(CHANNEL_ID)[0].timestamp;
        vm.warp(seededAt + 1);
        harness.slash(CHANNEL_ID, vm.addr(JOINER_PK));
        vm.warp(seededAt + 2);
        harness.slash(CHANNEL_ID, later);

        _join(CHANNEL_ID, FORK_ID);

        OnChainSlash[] memory slashes = harness.getOnChainSlashes(CHANNEL_ID);
        assertEq(slashes.length, 2);
        assertEq(slashes[0].participant, vm.addr(SLASHED_PK));
        assertEq(slashes[0].timestamp, seededAt);
        assertEq(slashes[1].participant, later);
        assertEq(slashes[1].timestamp, seededAt + 2);
        assertTrue(harness.depositCalled());
    }

    /// No slash is recorded before the joiner's, so every other one moves.
    function test_joinChannel_dropsTheJoinersSlashWhenItIsTheFirst() public {
        address[] memory participants = new address[](1);
        participants[0] = vm.addr(ELIGIBLE_PK);
        harness.seedChannel(FIRST_SLASH_CHANNEL_ID, FORK_ID, participants, vm.addr(JOINER_PK));
        uint256 seededAt = harness.getOnChainSlashes(FIRST_SLASH_CHANNEL_ID)[0].timestamp;
        address second = address(0x5EC0);
        address third = address(0x7412D);
        vm.warp(seededAt + 1);
        harness.slash(FIRST_SLASH_CHANNEL_ID, second);
        vm.warp(seededAt + 2);
        harness.slash(FIRST_SLASH_CHANNEL_ID, third);

        _join(FIRST_SLASH_CHANNEL_ID, FORK_ID);

        OnChainSlash[] memory slashes = harness.getOnChainSlashes(FIRST_SLASH_CHANNEL_ID);
        assertEq(slashes.length, 2);
        assertEq(slashes[0].participant, second);
        assertEq(slashes[0].timestamp, seededAt + 1);
        assertEq(slashes[1].participant, third);
        assertEq(slashes[1].timestamp, seededAt + 2);
    }

    function test_joinChannel_rejoinedPlayerCanBeSlashedAgain() public {
        harness.slash(CHANNEL_ID, vm.addr(JOINER_PK));
        _join(CHANNEL_ID, FORK_ID);

        vm.warp(block.timestamp + 5);
        harness.slash(CHANNEL_ID, vm.addr(JOINER_PK));

        OnChainSlash[] memory slashes = harness.getOnChainSlashes(CHANNEL_ID);
        assertEq(slashes.length, 2);
        assertEq(slashes[1].participant, vm.addr(JOINER_PK));
        assertEq(slashes[1].timestamp, block.timestamp);
    }

    function test_joinChannel_joinerWithoutSlash_keepsTheSlashes() public {
        _join(CHANNEL_ID, FORK_ID);

        OnChainSlash[] memory slashes = harness.getOnChainSlashes(CHANNEL_ID);
        assertEq(slashes.length, 1);
        assertEq(slashes[0].participant, vm.addr(SLASHED_PK));
    }

    function test_joinChannel_failedDeposit_keepsTheJoinersOldSlash() public {
        harness.slash(CHANNEL_ID, vm.addr(JOINER_PK));
        harness.setDepositShouldFail(true);
        JoinChannelConfirmation memory confirmation = _joinConfirmation(CHANNEL_ID);
        bytes32 snapshotHash = keccak256(abi.encode(harness.getStateSnapshot(CHANNEL_ID)));

        vm.expectRevert(
            abi.encodeWithSelector(
                ErrorJoinChannelAtomicFailure.selector, harness.STUB_FAILURE_INDEX(), harness.STUB_FAILURE_PARTICIPANT()
            )
        );
        vm.prank(vm.addr(JOINER_PK));
        harness.joinChannel(confirmation, snapshotHash, FORK_ID);

        OnChainSlash[] memory slashes = harness.getOnChainSlashes(CHANNEL_ID);
        assertEq(slashes.length, 2);
        assertEq(slashes[1].participant, vm.addr(JOINER_PK));
    }

    function test_topUpBalance_slashedParticipantRejected() public {
        address slashedParticipant = vm.addr(SLASHED_PK);
        JoinChannel memory topUp = JoinChannel({
            channelId: CHANNEL_ID,
            participant: slashedParticipant,
            deadlineTimestamp: block.timestamp + 120,
            balance: Balance({amount: 125, data: ""})
        });
        bytes memory encodedTopUp = abi.encode(topUp);

        JoinChannelConfirmation memory confirmation;
        confirmation.signedJoinChannel =
            SignedJoinChannel({encodedJoinChannel: encodedTopUp, signature: _sign(SLASHED_PK, encodedTopUp)});
        confirmation.signatures = new bytes[](1);
        confirmation.signatures[0] = _countersign(ELIGIBLE_PK, encodedTopUp);

        StateSnapshot memory snapshot = harness.getStateSnapshot(CHANNEL_ID);
        vm.expectRevert(abi.encodeWithSelector(ErrorTopUpBalanceParticipantSlashed.selector, slashedParticipant));
        vm.prank(slashedParticipant);
        harness.topUpBalance(confirmation, keccak256(abi.encode(snapshot)), FORK_ID);

        assertFalse(harness.depositCalled());
    }

    function test_joinChannel_wrongForkPinRejected() public {
        JoinChannel memory joinChannel = JoinChannel({
            channelId: CHANNEL_ID,
            participant: vm.addr(JOINER_PK),
            deadlineTimestamp: block.timestamp + 120,
            balance: Balance({amount: 500, data: ""})
        });
        bytes memory encodedJoinChannel = abi.encode(joinChannel);

        JoinChannelConfirmation memory confirmation;
        confirmation.signedJoinChannel = SignedJoinChannel({
            encodedJoinChannel: encodedJoinChannel, signature: _sign(JOINER_PK, encodedJoinChannel)
        });
        confirmation.signatures = new bytes[](1);
        confirmation.signatures[0] = _countersign(ELIGIBLE_PK, encodedJoinChannel);

        StateSnapshot memory snapshot = harness.getStateSnapshot(CHANNEL_ID);
        vm.expectRevert(
            abi.encodeWithSelector(RaceConditionSnapshotForkMismatch.selector, snapshot.forkId, keccak256("wrong-fork"))
        );
        vm.prank(joinChannel.participant);
        harness.joinChannel(confirmation, keccak256(abi.encode(snapshot)), keccak256("wrong-fork"));

        assertFalse(harness.depositCalled());
    }

    function test_topUpBalance_unknownParticipantRejected() public {
        JoinChannel memory topUp = JoinChannel({
            channelId: CHANNEL_ID,
            participant: vm.addr(JOINER_PK),
            deadlineTimestamp: block.timestamp + 120,
            balance: Balance({amount: 125, data: ""})
        });
        bytes memory encodedTopUp = abi.encode(topUp);

        JoinChannelConfirmation memory confirmation;
        confirmation.signedJoinChannel =
            SignedJoinChannel({encodedJoinChannel: encodedTopUp, signature: _sign(JOINER_PK, encodedTopUp)});
        confirmation.signatures = new bytes[](1);
        confirmation.signatures[0] = _countersign(ELIGIBLE_PK, encodedTopUp);

        StateSnapshot memory snapshot = harness.getStateSnapshot(CHANNEL_ID);
        vm.expectRevert(
            abi.encodeWithSelector(ErrorTopUpBalanceParticipantNotFound.selector, CHANNEL_ID, topUp.participant)
        );
        vm.prank(topUp.participant);
        harness.topUpBalance(confirmation, keccak256(abi.encode(snapshot)), FORK_ID);

        assertFalse(harness.depositCalled());
    }

    function test_joinChannel_invalidParticipantSignatureRejected() public {
        JoinChannel memory joinChannel = JoinChannel({
            channelId: CHANNEL_ID,
            participant: vm.addr(JOINER_PK),
            deadlineTimestamp: block.timestamp + 120,
            balance: Balance({amount: 500, data: ""})
        });
        bytes memory encodedJoinChannel = abi.encode(joinChannel);

        JoinChannelConfirmation memory confirmation;
        confirmation.signedJoinChannel = SignedJoinChannel({
            encodedJoinChannel: encodedJoinChannel, signature: _sign(ELIGIBLE_PK, encodedJoinChannel)
        });
        confirmation.signatures = new bytes[](1);
        confirmation.signatures[0] = _countersign(ELIGIBLE_PK, encodedJoinChannel);

        StateSnapshot memory snapshot = harness.getStateSnapshot(CHANNEL_ID);
        // the confirmation is signed by ELIGIBLE, so the recovered signer is not the declared participant
        vm.expectRevert(
            abi.encodeWithSelector(ErrorJoinChannelInvalidSignature.selector, vm.addr(JOINER_PK), vm.addr(ELIGIBLE_PK))
        );
        vm.prank(joinChannel.participant);
        harness.joinChannel(confirmation, keccak256(abi.encode(snapshot)), FORK_ID);

        assertFalse(harness.depositCalled());
    }

    function test_joinChannel_snapshotParticipantRejected() public {
        JoinChannel memory joinChannel = JoinChannel({
            channelId: CHANNEL_ID,
            participant: vm.addr(ELIGIBLE_PK),
            deadlineTimestamp: block.timestamp + 120,
            balance: Balance({amount: 500, data: ""})
        });
        bytes memory encodedJoinChannel = abi.encode(joinChannel);

        JoinChannelConfirmation memory confirmation;
        confirmation.signedJoinChannel = SignedJoinChannel({
            encodedJoinChannel: encodedJoinChannel, signature: _sign(ELIGIBLE_PK, encodedJoinChannel)
        });
        confirmation.signatures = new bytes[](1);
        confirmation.signatures[0] = _countersign(ELIGIBLE_PK, encodedJoinChannel);

        StateSnapshot memory snapshot = harness.getStateSnapshot(CHANNEL_ID);
        vm.expectRevert(
            abi.encodeWithSelector(ErrorJoinChannelParticipantAlreadyExists.selector, CHANNEL_ID, vm.addr(ELIGIBLE_PK))
        );
        vm.prank(joinChannel.participant);
        harness.joinChannel(confirmation, keccak256(abi.encode(snapshot)), FORK_ID);

        assertFalse(harness.depositCalled());
    }

    function test_joinChannel_exactDeadlineAccepted() public {
        JoinChannel memory joinChannel = JoinChannel({
            channelId: CHANNEL_ID,
            participant: vm.addr(JOINER_PK),
            deadlineTimestamp: block.timestamp,
            balance: Balance({amount: 500, data: ""})
        });
        bytes memory encodedJoinChannel = abi.encode(joinChannel);

        JoinChannelConfirmation memory confirmation;
        confirmation.signedJoinChannel = SignedJoinChannel({
            encodedJoinChannel: encodedJoinChannel, signature: _sign(JOINER_PK, encodedJoinChannel)
        });
        confirmation.signatures = new bytes[](1);
        confirmation.signatures[0] = _countersign(ELIGIBLE_PK, encodedJoinChannel);

        StateSnapshot memory snapshot = harness.getStateSnapshot(CHANNEL_ID);
        vm.prank(joinChannel.participant);
        harness.joinChannel(confirmation, keccak256(abi.encode(snapshot)), FORK_ID);

        assertTrue(harness.depositCalled());
        assertEq(harness.depositedParticipant(), joinChannel.participant);
    }

    /// Facet-level propagation shape only: a revert from the composable deposit
    /// reaches the caller unchanged. The payload the real loop builds is proven
    /// against the deployed diamond in StateChannelManagerProxyDeposit.t.sol.
    function test_joinChannel_depositRevertBubblesUnchanged() public {
        JoinChannel memory joinChannel = JoinChannel({
            channelId: CHANNEL_ID,
            participant: vm.addr(JOINER_PK),
            deadlineTimestamp: block.timestamp + 120,
            balance: Balance({amount: 500, data: ""})
        });
        bytes memory encodedJoinChannel = abi.encode(joinChannel);

        JoinChannelConfirmation memory confirmation;
        confirmation.signedJoinChannel = SignedJoinChannel({
            encodedJoinChannel: encodedJoinChannel, signature: _sign(JOINER_PK, encodedJoinChannel)
        });
        confirmation.signatures = new bytes[](1);
        confirmation.signatures[0] = _countersign(ELIGIBLE_PK, encodedJoinChannel);

        harness.setDepositShouldFail(true);
        StateSnapshot memory snapshot = harness.getStateSnapshot(CHANNEL_ID);
        // neither operand is one this join could produce, so an unchanged bubble
        // is distinguishable from a payload the facet rebuilt itself
        vm.expectRevert(
            abi.encodeWithSelector(
                ErrorJoinChannelAtomicFailure.selector, harness.STUB_FAILURE_INDEX(), harness.STUB_FAILURE_PARTICIPANT()
            )
        );
        vm.prank(joinChannel.participant);
        harness.joinChannel(confirmation, keccak256(abi.encode(snapshot)), FORK_ID);

        assertFalse(harness.depositCalled());
        assertEq(harness.depositedParticipant(), address(0));
    }

    function test_joinChannel_confirmationNotThresholdSignedRejected() public {
        // a second channel whose two participants are both eligible (nothing is
        // slashed on it), so the threshold set holds 2 addresses
        address[] memory expectedThresholdParticipants = _eligibleParticipantPair();
        harness.seedChannel(THRESHOLD_CHANNEL_ID, THRESHOLD_FORK_ID, expectedThresholdParticipants, address(0));

        JoinChannel memory joinChannel = JoinChannel({
            channelId: THRESHOLD_CHANNEL_ID,
            participant: vm.addr(JOINER_PK),
            deadlineTimestamp: block.timestamp + 120,
            balance: Balance({amount: 500, data: ""})
        });
        bytes memory encodedJoinChannel = abi.encode(joinChannel);

        JoinChannelConfirmation memory confirmation;
        confirmation.signedJoinChannel = SignedJoinChannel({
            encodedJoinChannel: encodedJoinChannel, signature: _sign(JOINER_PK, encodedJoinChannel)
        });
        // only one of the two threshold participants countersigned, so the
        // confirmation stays under threshold: required 2, supplied 1
        confirmation.signatures = new bytes[](1);
        confirmation.signatures[0] = _countersign(ELIGIBLE_PK, encodedJoinChannel);

        // the signer set, hand-built from the key this test signed with
        address[] memory expectedSigners = new address[](1);
        expectedSigners[0] = vm.addr(ELIGIBLE_PK);

        StateSnapshot memory snapshot = harness.getStateSnapshot(THRESHOLD_CHANNEL_ID);
        vm.expectRevert(
            abi.encodeWithSelector(
                ErrorJoinChannelConfirmationNotThresholdSigned.selector,
                joinChannel.participant,
                expectedThresholdParticipants,
                expectedSigners
            )
        );
        vm.prank(joinChannel.participant);
        harness.joinChannel(confirmation, keccak256(abi.encode(snapshot)), THRESHOLD_FORK_ID);

        assertFalse(harness.depositCalled());
    }

    function test_joinChannel_confirmationSignedByOutsiderNamesTheRecoveredSigner() public {
        // same two-member eligibility set as the shortfall case
        address[] memory expectedThresholdParticipants = _eligibleParticipantPair();
        harness.seedChannel(THRESHOLD_CHANNEL_ID, THRESHOLD_FORK_ID, expectedThresholdParticipants, address(0));

        JoinChannel memory joinChannel = JoinChannel({
            channelId: THRESHOLD_CHANNEL_ID,
            participant: vm.addr(JOINER_PK),
            deadlineTimestamp: block.timestamp + 120,
            balance: Balance({amount: 500, data: ""})
        });
        bytes memory encodedJoinChannel = abi.encode(joinChannel);

        JoinChannelConfirmation memory confirmation;
        confirmation.signedJoinChannel = SignedJoinChannel({
            encodedJoinChannel: encodedJoinChannel, signature: _sign(JOINER_PK, encodedJoinChannel)
        });
        // as many signatures as the threshold has members, but the second one is
        // the joiner signing for itself - counting alone cannot tell this apart
        // from a valid confirmation, only the recovered addresses can
        confirmation.signatures = new bytes[](2);
        confirmation.signatures[0] = _countersign(ELIGIBLE_PK, encodedJoinChannel);
        confirmation.signatures[1] = _countersign(JOINER_PK, encodedJoinChannel);

        address[] memory expectedSigners = new address[](2);
        expectedSigners[0] = vm.addr(ELIGIBLE_PK);
        expectedSigners[1] = vm.addr(JOINER_PK);

        StateSnapshot memory snapshot = harness.getStateSnapshot(THRESHOLD_CHANNEL_ID);
        vm.expectRevert(
            abi.encodeWithSelector(
                ErrorJoinChannelConfirmationNotThresholdSigned.selector,
                joinChannel.participant,
                expectedThresholdParticipants,
                expectedSigners
            )
        );
        vm.prank(joinChannel.participant);
        harness.joinChannel(confirmation, keccak256(abi.encode(snapshot)), THRESHOLD_FORK_ID);

        assertFalse(harness.depositCalled());
    }

    function test_joinChannel_disputedForkRejectionNamesChannelAndFork() public {
        // a channel of its own, so the open dispute window cannot leak into the
        // shared seeded channel the other cases join against
        harness.seedChannel(DISPUTED_CHANNEL_ID, DISPUTED_FORK_ID, _eligibleParticipantPair(), address(0));
        harness.seedDisputedFork(DISPUTED_CHANNEL_ID, DISPUTED_FORK_ID);

        JoinChannel memory joinChannel = JoinChannel({
            channelId: DISPUTED_CHANNEL_ID,
            participant: vm.addr(JOINER_PK),
            deadlineTimestamp: block.timestamp + 120,
            balance: Balance({amount: 500, data: ""})
        });
        bytes memory encodedJoinChannel = abi.encode(joinChannel);

        // fully countersigned by both threshold members, so the only thing left
        // that can reject this join is the undisputed-fork gate
        JoinChannelConfirmation memory confirmation;
        confirmation.signedJoinChannel = SignedJoinChannel({
            encodedJoinChannel: encodedJoinChannel, signature: _sign(JOINER_PK, encodedJoinChannel)
        });
        confirmation.signatures = new bytes[](2);
        confirmation.signatures[0] = _countersign(ELIGIBLE_PK, encodedJoinChannel);
        confirmation.signatures[1] = _countersign(SLASHED_PK, encodedJoinChannel);

        StateSnapshot memory snapshot = harness.getStateSnapshot(DISPUTED_CHANNEL_ID);
        // the two operands are separate constants with different preimages, so
        // a payload that swapped the channel and the fork would not match
        vm.expectRevert(
            abi.encodeWithSelector(RaceConditionJoinChannelForkDisputed.selector, DISPUTED_CHANNEL_ID, DISPUTED_FORK_ID)
        );
        vm.prank(joinChannel.participant);
        harness.joinChannel(confirmation, keccak256(abi.encode(snapshot)), DISPUTED_FORK_ID);

        assertFalse(harness.depositCalled());
    }

    function test_topUpBalance_disputedForkRejected() public {
        harness.seedChannel(DISPUTED_CHANNEL_ID, DISPUTED_FORK_ID, _eligibleParticipantPair(), address(0));
        harness.seedDisputedFork(DISPUTED_CHANNEL_ID, DISPUTED_FORK_ID);

        // an existing member topping up, countersigned by both threshold
        // members -> only the undisputed-fork gate can reject it
        JoinChannel memory topUp = JoinChannel({
            channelId: DISPUTED_CHANNEL_ID,
            participant: vm.addr(ELIGIBLE_PK),
            deadlineTimestamp: block.timestamp + 120,
            balance: Balance({amount: 500, data: ""})
        });
        bytes memory encodedTopUp = abi.encode(topUp);

        JoinChannelConfirmation memory confirmation;
        confirmation.signedJoinChannel =
            SignedJoinChannel({encodedJoinChannel: encodedTopUp, signature: _sign(ELIGIBLE_PK, encodedTopUp)});
        confirmation.signatures = new bytes[](2);
        confirmation.signatures[0] = _countersign(ELIGIBLE_PK, encodedTopUp);
        confirmation.signatures[1] = _countersign(SLASHED_PK, encodedTopUp);

        StateSnapshot memory snapshot = harness.getStateSnapshot(DISPUTED_CHANNEL_ID);
        vm.expectRevert(
            abi.encodeWithSelector(RaceConditionJoinChannelForkDisputed.selector, DISPUTED_CHANNEL_ID, DISPUTED_FORK_ID)
        );
        vm.prank(topUp.participant);
        harness.topUpBalance(confirmation, keccak256(abi.encode(snapshot)), DISPUTED_FORK_ID);

        assertFalse(harness.depositCalled());
    }

    /// The member countersigned for the snapshot it read; the snapshot moved before the join was submitted.
    function test_joinChannel_countersignaturesForAnEarlierSnapshotRejected() public {
        JoinChannelConfirmation memory confirmation = _joinConfirmation(CHANNEL_ID);
        harness.advanceSnapshot(CHANNEL_ID);
        bytes32 movedSnapshotHash = keccak256(abi.encode(harness.getStateSnapshot(CHANNEL_ID)));

        vm.expectPartialRevert(ErrorJoinChannelConfirmationNotThresholdSigned.selector);
        vm.prank(vm.addr(JOINER_PK));
        harness.joinChannel(confirmation, movedSnapshotHash, FORK_ID);

        assertFalse(harness.depositCalled());
    }

    /// A countersignature over the join alone names no snapshot, so it admits no one.
    function test_joinChannel_countersignaturesOverTheJoinAloneRejected() public {
        JoinChannelConfirmation memory confirmation = _joinConfirmation(CHANNEL_ID);
        confirmation.signatures[0] = _sign(ELIGIBLE_PK, confirmation.signedJoinChannel.encodedJoinChannel);
        bytes32 snapshotHash = keccak256(abi.encode(harness.getStateSnapshot(CHANNEL_ID)));

        vm.expectPartialRevert(ErrorJoinChannelConfirmationNotThresholdSigned.selector);
        vm.prank(vm.addr(JOINER_PK));
        harness.joinChannel(confirmation, snapshotHash, FORK_ID);

        assertFalse(harness.depositCalled());
    }

    function test_topUpBalance_countersignedForTheCurrentSnapshotAccepted() public {
        JoinChannelConfirmation memory confirmation = _topUpConfirmation();
        bytes32 snapshotHash = keccak256(abi.encode(harness.getStateSnapshot(CHANNEL_ID)));

        vm.prank(vm.addr(ELIGIBLE_PK));
        harness.topUpBalance(confirmation, snapshotHash, FORK_ID);

        assertTrue(harness.depositCalled());
        assertEq(harness.depositedParticipant(), vm.addr(ELIGIBLE_PK));
    }

    function test_topUpBalance_countersignaturesForAnEarlierSnapshotRejected() public {
        JoinChannelConfirmation memory confirmation = _topUpConfirmation();
        harness.advanceSnapshot(CHANNEL_ID);
        bytes32 movedSnapshotHash = keccak256(abi.encode(harness.getStateSnapshot(CHANNEL_ID)));

        vm.expectPartialRevert(ErrorJoinChannelConfirmationNotThresholdSigned.selector);
        vm.prank(vm.addr(ELIGIBLE_PK));
        harness.topUpBalance(confirmation, movedSnapshotHash, FORK_ID);

        assertFalse(harness.depositCalled());
    }

    function test_topUpBalance_countersignaturesOverTheTopUpAloneRejected() public {
        JoinChannelConfirmation memory confirmation = _topUpConfirmation();
        confirmation.signatures[0] = _sign(ELIGIBLE_PK, confirmation.signedJoinChannel.encodedJoinChannel);
        bytes32 snapshotHash = keccak256(abi.encode(harness.getStateSnapshot(CHANNEL_ID)));

        vm.expectPartialRevert(ErrorJoinChannelConfirmationNotThresholdSigned.selector);
        vm.prank(vm.addr(ELIGIBLE_PK));
        harness.topUpBalance(confirmation, snapshotHash, FORK_ID);

        assertFalse(harness.depositCalled());
    }

    /// The two-member eligibility set the threshold cases seed their channel
    /// with. Neither key is slashed on those channels, so the facet's threshold
    /// set is these two addresses in this order - hand-built here, never read
    /// back out of the facet under test.
    function _eligibleParticipantPair() internal pure returns (address[] memory participants) {
        participants = new address[](2);
        participants[0] = vm.addr(ELIGIBLE_PK);
        participants[1] = vm.addr(SLASHED_PK);
    }

    /// JOINER_PK's join, countersigned by the one unslashed member.
    function _joinConfirmation(bytes32 channelId) internal view returns (JoinChannelConfirmation memory confirmation) {
        bytes memory encodedJoinChannel = abi.encode(
            JoinChannel({
                channelId: channelId,
                participant: vm.addr(JOINER_PK),
                deadlineTimestamp: block.timestamp + 120,
                balance: Balance({amount: 500, data: ""})
            })
        );
        confirmation.signedJoinChannel = SignedJoinChannel({
            encodedJoinChannel: encodedJoinChannel, signature: _sign(JOINER_PK, encodedJoinChannel)
        });
        confirmation.signatures = new bytes[](1);
        confirmation.signatures[0] = _countersign(ELIGIBLE_PK, encodedJoinChannel);
    }

    /// The unslashed member's own top-up on CHANNEL_ID, countersigned by itself: it is the whole threshold set.
    function _topUpConfirmation() internal view returns (JoinChannelConfirmation memory confirmation) {
        bytes memory encodedTopUp = abi.encode(
            JoinChannel({
                channelId: CHANNEL_ID,
                participant: vm.addr(ELIGIBLE_PK),
                deadlineTimestamp: block.timestamp + 120,
                balance: Balance({amount: 125, data: ""})
            })
        );
        confirmation.signedJoinChannel =
            SignedJoinChannel({encodedJoinChannel: encodedTopUp, signature: _sign(ELIGIBLE_PK, encodedTopUp)});
        confirmation.signatures = new bytes[](1);
        confirmation.signatures[0] = _countersign(ELIGIBLE_PK, encodedTopUp);
    }

    function _join(bytes32 channelId, bytes32 forkId) internal {
        JoinChannelConfirmation memory confirmation = _joinConfirmation(channelId);
        bytes32 snapshotHash = keccak256(abi.encode(harness.getStateSnapshot(channelId)));
        vm.prank(vm.addr(JOINER_PK));
        harness.joinChannel(confirmation, snapshotHash, forkId);
    }

    /// A member's countersignature: the join together with the channel's current snapshot hash.
    function _countersign(uint256 privateKey, bytes memory encodedJoinChannel) internal view returns (bytes memory) {
        bytes32 channelId = abi.decode(encodedJoinChannel, (JoinChannel)).channelId;
        bytes32 snapshotHash = keccak256(abi.encode(harness.getStateSnapshot(channelId)));
        return _sign(privateKey, abi.encode(encodedJoinChannel, snapshotHash));
    }

    function _sign(uint256 privateKey, bytes memory encodedData) internal pure returns (bytes memory) {
        bytes32 digest = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", keccak256(encodedData)));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(privateKey, digest);
        return abi.encodePacked(r, s, v);
    }
}
