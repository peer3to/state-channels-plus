pragma solidity ^0.8.8;

import {Vm} from "forge-std/Vm.sol";
import {DiamondHarness} from "../harness/DiamondHarness.sol";
import {ReentrantConsumerFacet, TransferObserver} from "../harness/ReentrantConsumerFacet.sol";
import {StateChannelManagerInterface} from "../../../contracts/V1/StateChannelManagerInterface.sol";
import {StateChannelManagerEvents} from "../../../contracts/V1/StateChannelManagerEvents.sol";
import {AConsumerFacet} from "../../../contracts/V1/StateChannelDiamondProxy/AConsumerFacet.sol";
import "../../../contracts/V1/StateChannelDiamondProxy/Errors.sol";
import {ReducedForkSeeder} from "../harness/DisputeWindowSeeding.sol";
import {ClosedChannelResidualConsumerFacet} from "../harness/ClosedChannelResidualConsumerFacet.sol";
import {ResidualRefusingConsumerFacet} from "../harness/ResidualRefusingConsumerFacet.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

contract StateSnapshotFacetOpenChannelRegistryTest is DiamondHarness, TransferObserver {
    StateChannelManagerInterface internal diamond;

    uint256 internal constant ALICE_PK = 0xA11CE;
    uint256 internal constant BOB_PK = 0xB0B;
    bytes32 internal constant CHANNEL_A = keccak256("registry-channel-a");
    bytes32 internal constant CHANNEL_B = keccak256("registry-channel-b");
    bytes32 internal constant CHANNEL_C = keccak256("registry-channel-c");

    // the open that the next deposit makes, empty for none
    bytes internal reentrantOpen;
    // the call that the next transfer makes as `reentrantSender`, empty for none, and its revert data
    bytes internal reentrantCall;
    address internal reentrantSender;
    bool internal reentrantCallPasses;
    bytes internal reentrantRevert;
    uint256 internal paidAmount;
    // whether CHANNEL_A was open at every deposit
    bool internal openAtDeposit = true;

    function setUp() public {
        diamond = deployDiamond();
    }

    function onWithdraw(ExitChannel memory exitChannel) external override {
        paidAmount += exitChannel.balance.amount;
        _reenter();
    }

    function _reenter() internal {
        bytes memory encoded = reentrantCall;
        if (encoded.length == 0) return;
        delete reentrantCall;
        vm.prank(reentrantSender);
        (bool success, bytes memory result) = address(diamond).call(encoded);
        assertEq(success, reentrantCallPasses, "the nested call's result");
        reentrantRevert = result;
    }

    function onDeposit() external override {
        (bool open,) = diamond.isChannelOpen(CHANNEL_A);
        openAtDeposit = openAtDeposit && open;
        _reenter();
        bytes memory encoded = reentrantOpen;
        if (encoded.length == 0) return;
        delete reentrantOpen;
        _open(abi.decode(encoded, (OpenChannelConfirmation)));
    }

    function test_open_reenteredByItsOwnDeposit_revertsBothOpens() public {
        vm.etch(address(consumerFacet), address(new ReentrantConsumerFacet(this)).code);
        uint256[] memory amounts = new uint256[](2);
        (amounts[0], amounts[1]) = (3, 4);
        OpenChannelConfirmation memory confirmation =
            _openChannelConfirmation(CHANNEL_A, _twoPartyPrivateKeys(), amounts);
        reentrantOpen = abi.encode(confirmation);

        // the inner open's revert is the reason the first deposit failed
        vm.expectRevert(
            abi.encodeWithSelector(
                ErrorJoinChannelAtomicFailure.selector,
                uint256(0),
                vm.addr(_twoPartyPrivateKeys()[0]),
                abi.encodeWithSelector(RaceConditionChannelAlreadyOpen.selector, CHANNEL_A)
            )
        );
        _open(confirmation);

        _assertRegistry(new bytes32[](0));
        (bool open,) = diamond.isChannelOpen(CHANNEL_A);
        assertFalse(open, "neither open stays");
        ChannelBalance memory balance = diamond.getChannelBalance(CHANNEL_A);
        assertEq(balance.latestInboundMessageBlockHash, bytes32(0), "no deposit block stays");
        assertEq(balance.latestInboundMessageBlockHeight, 0, "no inbound height stays");
        assertEq(balance.totalDeposits.amount, 0, "no deposit stays");

        // premise - the same terms open the channel when the deposit does not re-enter
        delete reentrantOpen;
        _open(confirmation);
        _assertRegistry(_oneId(CHANNEL_A));
        assertEq(diamond.getChannelBalance(CHANNEL_A).totalDeposits.amount, 7, "each deposit counted once");
    }

    function test_open_storesTheChannelBeforeItTakesTheFirstDeposit() public {
        vm.etch(address(consumerFacet), address(new ReentrantConsumerFacet(this)).code);

        _openChannel(CHANNEL_A, _twoPartyPrivateKeys());

        assertTrue(openAtDeposit, "a depositor's code sees the open channel");
    }

    function test_joinChannel_reenteredByItsOwnDeposit_countsTheJoinOnce() public {
        _openChannel(CHANNEL_A, _twoPartyPrivateKeys());
        vm.etch(address(consumerFacet), address(new ReentrantConsumerFacet(this)).code);
        uint256 joinerPk = 0xCAFE;
        JoinChannel memory join = JoinChannel({
            channelId: CHANNEL_A,
            participant: vm.addr(joinerPk),
            deadlineTimestamp: block.timestamp + 120,
            balance: Balance({amount: 5, data: ""})
        });
        StateSnapshot memory snapshot = diamond.getStateSnapshot(CHANNEL_A);
        bytes32 snapshotHash = keccak256(abi.encode(snapshot));
        JoinChannelConfirmation memory confirmation =
            _joinConfirmation(join, joinerPk, _twoPartyPrivateKeys(), snapshotHash);
        uint256 depositsBefore = diamond.getChannelBalance(CHANNEL_A).totalDeposits.amount;
        reentrantCall = abi.encodeCall(diamond.joinChannel, (confirmation, snapshotHash, snapshot.forkId));
        reentrantSender = join.participant;

        vm.prank(join.participant);
        diamond.joinChannel(confirmation, snapshotHash, snapshot.forkId);

        assertEq(
            reentrantRevert,
            abi.encodeWithSelector(ErrorJoinChannelParticipantAlreadyExists.selector, CHANNEL_A, join.participant),
            "the nested join meets the counted one"
        );
        assertEq(diamond.getChannelBalance(CHANNEL_A).totalDeposits.amount, depositsBefore + 5, "counted once");
    }

    function test_updateStateSnapshotSameFork_reenteredByItsOwnExit_paysTheExitOnce() public {
        _openChannel(CHANNEL_A, _twoPartyPrivateKeys());
        _deposit(CHANNEL_A, ALICE_PK, 10);
        address[] memory participants = new address[](2);
        participants[0] = vm.addr(ALICE_PK);
        participants[1] = vm.addr(BOB_PK);
        MessageBlock[] memory outbound = _exitBlock(CHANNEL_A, participants[0], 3);
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(CHANNEL_A, participants, _twoPartyPrivateKeys(), outbound);
        vm.etch(address(consumerFacet), address(new ReentrantConsumerFacet(this)).code);
        reentrantCall = abi.encodeCall(diamond.updateStateSnapshotSameFork, (CHANNEL_A, proofs, snapshots, outbound));

        diamond.updateStateSnapshotSameFork(CHANNEL_A, proofs, snapshots, outbound);

        uint256 height = snapshots[snapshots.length - 1].blockHeight;
        assertEq(
            reentrantRevert,
            abi.encodeWithSelector(RaceConditionBlockHeightTooOld.selector, height, height),
            "the nested update meets the stored snapshot"
        );
        assertEq(paidAmount, 3, "paid once");
        assertEq(diamond.getChannelBalance(CHANNEL_A).totalWithdrawals.amount, 3, "counted once");
    }

    function test_updateStateSnapshotFork_reenteredByItsOwnExit_paysTheExitOnce() public {
        vm.warp(1_000_000);
        _openChannel(CHANNEL_A, _twoPartyPrivateKeys());
        _deposit(CHANNEL_A, ALICE_PK, 10);
        MessageBlock[] memory outbound = _exitBlock(CHANNEL_A, vm.addr(ALICE_PK), 3);
        // the reduced fork's genesis commits the exit
        address[] memory participants = diamond.getStateSnapshot(CHANNEL_A).snapshotData.participants;
        (, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(CHANNEL_A, participants, _twoPartyPrivateKeys(), outbound);
        StateSnapshot memory genesis = _seedReducedFork(snapshots[0].snapshotData);
        vm.etch(address(consumerFacet), address(new ReentrantConsumerFacet(this)).code);
        reentrantCall = abi.encodeCall(diamond.updateStateSnapshotFork, (CHANNEL_A, genesis, outbound));
        reentrantCallPasses = true;

        diamond.updateStateSnapshotFork(CHANNEL_A, genesis, outbound);

        assertEq(reentrantCall.length, 0, "the exit made the nested update");
        assertEq(paidAmount, 3, "paid once");
        assertEq(diamond.getChannelBalance(CHANNEL_A).totalWithdrawals.amount, 3, "counted once");
        assertEq(diamond.getStateSnapshot(CHANNEL_A).forkId, genesis.forkId, "the fork is adopted");
    }

    function test_updateStateSnapshotSameFork_finalCloseRemovesFirstAndRepairsMovedIndex() public {
        _openThreeChannels();

        _closeChannel(CHANNEL_A, _twoPartyPrivateKeys());
        _assertRegistry(_twoIds(CHANNEL_C, CHANNEL_B));
        _closeChannel(CHANNEL_C, _twoPartyPrivateKeys());
        _assertRegistry(_oneId(CHANNEL_B));
    }

    function test_updateStateSnapshotSameFork_finalCloseRemovesMiddle() public {
        _openThreeChannels();

        _closeChannel(CHANNEL_B, _twoPartyPrivateKeys());

        _assertRegistry(_twoIds(CHANNEL_A, CHANNEL_C));
    }

    function test_updateStateSnapshotSameFork_finalCloseRemovesLast() public {
        _openThreeChannels();

        _closeChannel(CHANNEL_C, _twoPartyPrivateKeys());

        _assertRegistry(_twoIds(CHANNEL_A, CHANNEL_B));
    }

    // the close deletes the channel's inbound records: an absent block proves nothing about its author any more
    function test_isUncommittedInboundMessageBlock_finalCloseGivesNoVerdict() public {
        _openChannel(CHANNEL_A, _twoPartyPrivateKeys());
        MessageBlock memory absent;
        absent.blockHeight = diamond.getStateSnapshot(CHANNEL_A).snapshotData.latestInboundMessageBlockHeight + 1;
        assertTrue(diamond.isUncommittedInboundMessageBlock(CHANNEL_A, absent), "open: never committed");

        _closeChannel(CHANNEL_A, _twoPartyPrivateKeys());

        assertFalse(diamond.isUncommittedInboundMessageBlock(CHANNEL_A, absent), "closed: no verdict");
    }

    function test_updateStateSnapshotSameFork_repeatedFinalCloseDoesNotChangeRegistry() public {
        _openChannel(CHANNEL_A, _twoPartyPrivateKeys());
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(CHANNEL_A, new address[](0), _twoPartyPrivateKeys());
        MessageBlock[] memory outbound = new MessageBlock[](0);
        diamond.updateStateSnapshotSameFork(CHANNEL_A, proofs, snapshots, outbound);

        (bool open,) = diamond.isChannelOpen(CHANNEL_A);
        assertFalse(open);
        assertEq(diamond.getOpenChannelCount(), 0);

        vm.expectRevert();
        diamond.updateStateSnapshotSameFork(CHANNEL_A, proofs, snapshots, outbound);
        assertEq(diamond.getOpenChannelCount(), 0);
    }

    function test_open_afterFinalCloseAppendsChannelExactlyOnce() public {
        _openChannel(CHANNEL_A, _twoPartyPrivateKeys());
        _closeChannel(CHANNEL_A, _twoPartyPrivateKeys());

        _openChannel(CHANNEL_A, _twoPartyPrivateKeys());

        _assertRegistry(_oneId(CHANNEL_A));
        (bool open,) = diamond.isChannelOpen(CHANNEL_A);
        assertTrue(open);
    }

    function test_finalClose_keepsTheFreedTailSlotWritten_pagesStopAtTheCount() public {
        _openThreeChannels();

        _closeChannel(CHANNEL_C, _twoPartyPrivateKeys());

        assertEq(uint256(vm.load(address(diamond), bytes32(OPEN_CHANNEL_COUNT_SLOT))), 2, "count slot");
        assertEq(vm.load(address(diamond), _positionSlot(2)), CHANNEL_C, "tail slot keeps the closed id");
        assertEq(diamond.getOpenChannelIds(2, 1).length, 0, "page at the count");
        assertEq(diamond.getOpenChannelIds(1, 10).length, 1, "page past the count");
        _assertRegistry(_twoIds(CHANNEL_A, CHANNEL_B));
    }

    function test_open_afterCloseOverwritesTheFreedSlot_createsNoListSlot() public {
        _openThreeChannels();
        _closeChannel(CHANNEL_B, _twoPartyPrivateKeys());
        bytes32 channelD = keccak256("registry-channel-d");

        vm.startStateDiffRecording();
        _openChannel(channelD, _twoPartyPrivateKeys());
        Vm.AccountAccess[] memory accesses = vm.stopAndReturnStateDiff();

        bool listWrite;
        for (uint256 i = 0; i < accesses.length; i++) {
            for (uint256 j = 0; j < accesses[i].storageAccesses.length; j++) {
                Vm.StorageAccess memory access = accesses[i].storageAccesses[j];
                if (access.account != address(diamond) || !access.isWrite) continue;
                if (access.slot == _positionSlot(2)) {
                    assertEq(access.previousValue, CHANNEL_C, "the freed tail slot still holds the moved entry");
                    assertEq(access.newValue, channelD, "the open overwrites it");
                    listWrite = true;
                }
                if (access.slot == bytes32(OPEN_CHANNEL_COUNT_SLOT)) {
                    assertEq(uint256(access.previousValue), 2, "count before");
                }
            }
        }
        assertTrue(listWrite, "the open wrote the freed slot");
        _assertRegistry(_threeIds(CHANNEL_A, CHANNEL_C, channelD));
    }

    function test_onlyChannelClose_emptiesTheList_reopenTakesPositionZero() public {
        _openChannel(CHANNEL_A, _twoPartyPrivateKeys());

        _closeChannel(CHANNEL_A, _twoPartyPrivateKeys());
        _assertRegistry(new bytes32[](0));

        _openChannel(CHANNEL_B, _twoPartyPrivateKeys());
        _assertRegistry(_oneId(CHANNEL_B));
        assertEq(vm.load(address(diamond), _positionSlot(0)), CHANNEL_B, "position 0 rewritten");
    }

    function test_packedPosition_survivesInboundHeightWrites_andLeavesTheHeightIntact() public {
        _openThreeChannels();
        // channel C sits at position 2; a deposit moves its inbound height, which shares the slot
        _deposit(CHANNEL_C, ALICE_PK, 5);
        assertEq(diamond.getChannelBalance(CHANNEL_C).latestInboundMessageBlockHeight, 2, "height after deposit");

        // closing A moves C to position 0 through the packed half
        _closeChannel(CHANNEL_A, _twoPartyPrivateKeys());
        _assertRegistry(_twoIds(CHANNEL_C, CHANNEL_B));
        assertEq(diamond.getChannelBalance(CHANNEL_C).latestInboundMessageBlockHeight, 2, "height kept by the move");

        _deposit(CHANNEL_C, BOB_PK, 7);
        assertEq(diamond.getChannelBalance(CHANNEL_C).latestInboundMessageBlockHeight, 3, "height after the move");
        // the position written by the move is the one the close reads
        _closeChannel(CHANNEL_C, _twoPartyPrivateKeys());
        _assertRegistry(_oneId(CHANNEL_B));
        _closeChannel(CHANNEL_B, _twoPartyPrivateKeys());
        _assertRegistry(new bytes32[](0));
    }

    function test_updateStateSnapshotSameFork_finalClosePaysTheResidualToAddressZero() public {
        _openChannel(CHANNEL_A, _twoPartyPrivateKeys());
        _deposit(CHANNEL_A, ALICE_PK, 5);
        ExitChannel memory residual = ExitChannel({participant: address(0), balance: Balance({amount: 5, data: ""})});

        vm.expectCall(address(consumerFacet), abi.encodeCall(AConsumerFacet.withdraw, (residual)), 1);
        vm.recordLogs();
        _closeChannel(CHANNEL_A, _twoPartyPrivateKeys());
        Vm.Log[] memory logs = vm.getRecordedLogs();

        Balance[] memory updates = _withdrawalUpdates(logs, CHANNEL_A);
        assertEq(updates.length, 2, "the outbound update, then the residual");
        assertEq(updates[1].amount, 5, "the last update carries the residual");
    }

    function test_updateStateSnapshotSameFork_finalCloseWithAnExitPaysTheExitThenTheResidual() public {
        _openChannel(CHANNEL_A, _twoPartyPrivateKeys());
        _deposit(CHANNEL_A, ALICE_PK, 5);
        address alice = vm.addr(ALICE_PK);
        MessageBlock[] memory outbound = _exitBlock(CHANNEL_A, alice, 3);
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(CHANNEL_A, new address[](0), _twoPartyPrivateKeys(), outbound);

        vm.expectCall(address(consumerFacet), abi.encodeCall(AConsumerFacet.withdraw, (_exit(alice, 3))), 1);
        vm.expectCall(address(consumerFacet), abi.encodeCall(AConsumerFacet.withdraw, (_exit(address(0), 2))), 1);
        vm.recordLogs();
        diamond.updateStateSnapshotSameFork(CHANNEL_A, proofs, snapshots, outbound);

        Balance[] memory updates = _withdrawalUpdates(vm.getRecordedLogs(), CHANNEL_A);
        assertEq(updates.length, 2, "the outbound update, then the residual");
        assertEq(updates[0].amount, 3, "the outbound range pays the exit first");
        assertEq(updates[1].amount, 5, "the residual is what the exit left");
    }

    function test_updateStateSnapshotSameFork_finalCloseAfterAnEarlierExitPaysWhatIsLeft() public {
        _openChannel(CHANNEL_A, _twoPartyPrivateKeys());
        _deposit(CHANNEL_A, ALICE_PK, 5);
        address alice = vm.addr(ALICE_PK);
        address[] memory participants = new address[](2);
        participants[0] = alice;
        participants[1] = vm.addr(BOB_PK);
        MessageBlock[] memory outbound = _exitBlock(CHANNEL_A, alice, 3);
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(CHANNEL_A, participants, _twoPartyPrivateKeys(), outbound);
        diamond.updateStateSnapshotSameFork(CHANNEL_A, proofs, snapshots, outbound);

        vm.expectCall(address(consumerFacet), abi.encodeCall(AConsumerFacet.withdraw, (_exit(address(0), 2))), 1);
        vm.recordLogs();
        _closeChannel(CHANNEL_A, _twoPartyPrivateKeys());

        Balance[] memory updates = _withdrawalUpdates(vm.getRecordedLogs(), CHANNEL_A);
        assertEq(updates[updates.length - 1].amount, 5, "the earlier exit and the residual");
    }

    function test_updateStateSnapshotSameFork_finalCloseThatExitsEveryDepositPaysNoResidual() public {
        _openChannel(CHANNEL_A, _twoPartyPrivateKeys());
        _deposit(CHANNEL_A, ALICE_PK, 5);
        address alice = vm.addr(ALICE_PK);
        MessageBlock[] memory outbound = _exitBlock(CHANNEL_A, alice, 5);
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(CHANNEL_A, new address[](0), _twoPartyPrivateKeys(), outbound);

        vm.expectCall(address(consumerFacet), abi.encodeWithSelector(AConsumerFacet.withdraw.selector), 1);
        vm.expectCall(address(consumerFacet), abi.encodeCall(AConsumerFacet.withdraw, (_exit(alice, 5))), 1);
        vm.recordLogs();
        diamond.updateStateSnapshotSameFork(CHANNEL_A, proofs, snapshots, outbound);

        Balance[] memory updates = _withdrawalUpdates(vm.getRecordedLogs(), CHANNEL_A);
        assertEq(updates.length, 1, "only the outbound update");
        assertEq(updates[0].amount, 5);
    }

    function test_updateStateSnapshotSameFork_replayedFundedCloseDoesNotPayTheResidualAgain() public {
        _openChannel(CHANNEL_A, _twoPartyPrivateKeys());
        _deposit(CHANNEL_A, ALICE_PK, 5);
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(CHANNEL_A, new address[](0), _twoPartyPrivateKeys());
        diamond.updateStateSnapshotSameFork(CHANNEL_A, proofs, snapshots, new MessageBlock[](0));

        vm.expectCall(address(consumerFacet), abi.encodeWithSelector(AConsumerFacet.withdraw.selector), 0);
        vm.expectRevert(
            abi.encodeWithSelector(RaceConditionSnapshotForkMismatch.selector, bytes32(0), snapshots[0].forkId)
        );
        diamond.updateStateSnapshotSameFork(CHANNEL_A, proofs, snapshots, new MessageBlock[](0));
    }

    function test_updateStateSnapshotSameFork_paysTheResidualOnceNothingOfTheChannelIsLeft() public {
        _openChannel(CHANNEL_A, _twoPartyPrivateKeys());
        _deposit(CHANNEL_A, ALICE_PK, 5);
        ClosedChannelResidualConsumerFacet consumer = new ClosedChannelResidualConsumerFacet(CHANNEL_A);
        vm.etch(address(consumerFacet), address(consumer).code);

        // the consumer refuses the exit and the residual, and with them the close, while anything is left
        MessageBlock[] memory outbound = _exitBlock(CHANNEL_A, vm.addr(ALICE_PK), 3);
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(CHANNEL_A, new address[](0), _twoPartyPrivateKeys(), outbound);
        vm.expectCall(address(consumerFacet), abi.encodeWithSelector(AConsumerFacet.withdraw.selector), 2);
        diamond.updateStateSnapshotSameFork(CHANNEL_A, proofs, snapshots, outbound);
    }

    function test_updateStateSnapshotSameFork_refusedResidualRevertsTheWholeClose() public {
        _assertRefusedResidualRevertsTheClose(
            false, abi.encodeWithSelector(ErrorResidualWithdrawalFailed.selector, CHANNEL_A, uint256(2))
        );
    }

    function test_updateStateSnapshotSameFork_revertingResidualRevertsTheWholeClose() public {
        _assertRefusedResidualRevertsTheClose(true, abi.encodeWithSignature("Error(string)", "residual refused"));
    }

    function test_updateStateSnapshotFork_adoptingAZeroParticipantForkPaysTheResidualToAddressZero() public {
        vm.warp(1_000_000);
        _openChannel(CHANNEL_A, _twoPartyPrivateKeys());
        _deposit(CHANNEL_A, ALICE_PK, 5);
        // the reduced fork's genesis: nobody left, the deposit counted at its inbound head
        (, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(CHANNEL_A, new address[](0), _twoPartyPrivateKeys());
        StateSnapshot memory genesis = _seedReducedFork(snapshots[0].snapshotData);
        ExitChannel memory residual = ExitChannel({participant: address(0), balance: Balance({amount: 5, data: ""})});

        vm.expectCall(address(consumerFacet), abi.encodeCall(AConsumerFacet.withdraw, (residual)), 1);
        vm.recordLogs();
        diamond.updateStateSnapshotFork(CHANNEL_A, genesis, new MessageBlock[](0));

        Balance[] memory updates = _withdrawalUpdates(vm.getRecordedLogs(), CHANNEL_A);
        assertEq(updates[updates.length - 1].amount, 5, "the residual is withdrawn");
        (bool open,) = diamond.isChannelOpen(CHANNEL_A);
        assertFalse(open, "the adopted fork closes the channel");
    }

    /// CHANNEL_A's fork was disputed and reduced to the returned genesis, which holds `data`.
    function _seedReducedFork(SnapshotData memory data) internal returns (StateSnapshot memory genesis) {
        genesis.snapshotData = data;
        genesis.snapshotData.originForkId = diamond.getStateSnapshot(CHANNEL_A).forkId;
        genesis.forkId = keccak256(abi.encode(genesis.snapshotData));
        bytes memory proxyCode = address(diamond).code;
        vm.etch(address(diamond), type(ReducedForkSeeder).runtimeCode);
        genesis.timestamp = ReducedForkSeeder(address(diamond)).seedReducedFork(CHANNEL_A, genesis.forkId);
        vm.etch(address(diamond), proxyCode);
    }

    function test_updateStateSnapshotSameFork_openChannelKeepsItsCustody() public {
        _openChannel(CHANNEL_A, _twoPartyPrivateKeys());
        _deposit(CHANNEL_A, ALICE_PK, 5);
        address[] memory participants = new address[](2);
        participants[0] = vm.addr(ALICE_PK);
        participants[1] = vm.addr(BOB_PK);
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(CHANNEL_A, participants, _twoPartyPrivateKeys());

        vm.expectCall(address(consumerFacet), abi.encodeWithSelector(AConsumerFacet.withdraw.selector), 0);
        diamond.updateStateSnapshotSameFork(CHANNEL_A, proofs, snapshots, new MessageBlock[](0));

        assertEq(diamond.getChannelBalance(CHANNEL_A).totalWithdrawals.amount, 0);
    }

    function test_lifecycleEvents_reconstructPagedOpenChannelRegistry() public {
        vm.recordLogs();
        _openThreeChannels();
        _closeChannel(CHANNEL_B, _twoPartyPrivateKeys());
        Vm.Log[] memory logs = vm.getRecordedLogs();

        bytes32[] memory live = new bytes32[](3);
        uint256 liveCount;
        bytes32 openedTopic = StateChannelManagerEvents.ChannelOpened.selector;
        bytes32 snapshotTopic = StateChannelManagerEvents.StateSnapshotUpdated.selector;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics.length < 2) continue;
            bytes32 channelId = logs[i].topics[1];
            if (logs[i].topics[0] == openedTopic) {
                live[liveCount] = channelId;
                liveCount += 1;
            } else if (logs[i].topics[0] == snapshotTopic) {
                StateSnapshot memory snapshot = abi.decode(logs[i].data, (StateSnapshot));
                if (snapshot.snapshotData.participants.length == 0) {
                    for (uint256 j = 0; j < liveCount; j++) {
                        if (live[j] != channelId) continue;
                        live[j] = live[liveCount - 1];
                        liveCount -= 1;
                        break;
                    }
                }
            }
        }

        bytes32[] memory registry = diamond.getOpenChannelIds(0, type(uint256).max);
        assertEq(registry.length, liveCount);
        for (uint256 i = 0; i < liveCount; i++) {
            assertEq(registry[i], live[i]);
        }
    }

    function _assertRefusedResidualRevertsTheClose(bool consumerReverts, bytes memory expectedRevert) internal {
        _openChannel(CHANNEL_A, _twoPartyPrivateKeys());
        bytes32 headInboundHash = keccak256(abi.encode(_deposit(CHANNEL_A, ALICE_PK, 5)));
        MessageBlock[] memory outbound = _exitBlock(CHANNEL_A, vm.addr(ALICE_PK), 3);
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(CHANNEL_A, new address[](0), _twoPartyPrivateKeys(), outbound);
        bytes32 snapshotBefore = keccak256(abi.encode(diamond.getStateSnapshot(CHANNEL_A)));
        vm.etch(address(consumerFacet), address(new ResidualRefusingConsumerFacet(consumerReverts)).code);

        vm.expectRevert(expectedRevert);
        diamond.updateStateSnapshotSameFork(CHANNEL_A, proofs, snapshots, outbound);

        assertEq(keccak256(abi.encode(diamond.getStateSnapshot(CHANNEL_A))), snapshotBefore, "snapshot unchanged");
        (bool open,) = diamond.isChannelOpen(CHANNEL_A);
        assertTrue(open, "the channel stays open");
        assertTrue(diamond.hasInboundMessageBlock(CHANNEL_A, headInboundHash), "the inbound head stays stored");
        assertEq(diamond.getChannelBalance(CHANNEL_A).totalWithdrawals.amount, 0, "the leaver's exit rolls back too");
    }

    function _exit(address participant, uint256 amount) internal pure returns (ExitChannel memory) {
        return ExitChannel({participant: participant, balance: Balance({amount: amount, data: ""})});
    }

    function _openThreeChannels() internal {
        uint256[] memory pks = _twoPartyPrivateKeys();
        _openChannel(CHANNEL_A, pks);
        _openChannel(CHANNEL_B, pks);
        _openChannel(CHANNEL_C, pks);
    }

    function _withdrawalUpdates(Vm.Log[] memory logs, bytes32 channelId)
        internal
        pure
        returns (Balance[] memory updates)
    {
        updates = new Balance[](logs.length);
        uint256 count;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics.length < 2 || logs[i].topics[1] != channelId) continue;
            if (logs[i].topics[0] != StateChannelManagerEvents.WithdrawalsUpdated.selector) continue;
            updates[count++] = abi.decode(logs[i].data, (Balance));
        }
        assembly {
            mstore(updates, count)
        }
    }

    function _assertRegistry(bytes32[] memory expected) internal view {
        assertEq(diamond.getOpenChannelCount(), expected.length);
        bytes32[] memory actual = diamond.getOpenChannelIds(0, type(uint256).max);
        assertEq(actual.length, expected.length);
        for (uint256 i = 0; i < expected.length; i++) {
            assertEq(actual[i], expected[i]);
        }
    }

    function _positionSlot(uint256 position) internal pure returns (bytes32) {
        return keccak256(abi.encode(position, OPEN_CHANNEL_IDS_SLOT));
    }

    function _oneId(bytes32 a) internal pure returns (bytes32[] memory ids) {
        ids = new bytes32[](1);
        ids[0] = a;
    }

    function _twoIds(bytes32 a, bytes32 b) internal pure returns (bytes32[] memory ids) {
        ids = new bytes32[](2);
        ids[0] = a;
        ids[1] = b;
    }

    function _threeIds(bytes32 a, bytes32 b, bytes32 c) internal pure returns (bytes32[] memory ids) {
        ids = new bytes32[](3);
        ids[0] = a;
        ids[1] = b;
        ids[2] = c;
    }
}
