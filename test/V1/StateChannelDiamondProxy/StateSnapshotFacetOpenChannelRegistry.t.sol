pragma solidity ^0.8.8;

import {Vm} from "forge-std/Vm.sol";
import {DiamondHarness} from "../harness/DiamondHarness.sol";
import {StateChannelManagerInterface} from "../../../contracts/V1/StateChannelManagerInterface.sol";
import {StateChannelManagerEvents} from "../../../contracts/V1/StateChannelManagerEvents.sol";
import {AConsumerFacet} from "../../../contracts/V1/StateChannelDiamondProxy/AConsumerFacet.sol";
import {ErrorResidualWithdrawalFailed} from "../../../contracts/V1/StateChannelDiamondProxy/Errors.sol";
import {ReducedForkSeeder} from "../harness/DisputeWindowSeeding.sol";
import {ResidualRefusingConsumerFacet} from "../harness/ResidualRefusingConsumerFacet.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

contract StateSnapshotFacetOpenChannelRegistryTest is DiamondHarness {
    StateChannelManagerInterface internal diamond;

    uint256 internal constant ALICE_PK = 0xA11CE;
    uint256 internal constant BOB_PK = 0xB0B;
    bytes32 internal constant CHANNEL_A = keccak256("registry-channel-a");
    bytes32 internal constant CHANNEL_B = keccak256("registry-channel-b");
    bytes32 internal constant CHANNEL_C = keccak256("registry-channel-c");

    function setUp() public {
        diamond = deployDiamond();
    }

    function test_updateStateSnapshotSameFork_finalCloseRemovesFirstAndRepairsMovedIndex() public {
        _openThreeChannels();

        _closeChannel(CHANNEL_A);
        _assertRegistry(_twoIds(CHANNEL_C, CHANNEL_B));
        _closeChannel(CHANNEL_C);
        _assertRegistry(_oneId(CHANNEL_B));
    }

    function test_updateStateSnapshotSameFork_finalCloseRemovesMiddle() public {
        _openThreeChannels();

        _closeChannel(CHANNEL_B);

        _assertRegistry(_twoIds(CHANNEL_A, CHANNEL_C));
    }

    function test_updateStateSnapshotSameFork_finalCloseRemovesLast() public {
        _openThreeChannels();

        _closeChannel(CHANNEL_C);

        _assertRegistry(_twoIds(CHANNEL_A, CHANNEL_B));
    }

    function test_updateStateSnapshotSameFork_repeatedFinalCloseDoesNotChangeRegistry() public {
        _openChannel(CHANNEL_A, _privateKeys());
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(CHANNEL_A, new address[](0), _privateKeys());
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
        _openChannel(CHANNEL_A, _privateKeys());
        _closeChannel(CHANNEL_A);

        _openChannel(CHANNEL_A, _privateKeys());

        _assertRegistry(_oneId(CHANNEL_A));
        (bool open,) = diamond.isChannelOpen(CHANNEL_A);
        assertTrue(open);
    }

    function test_updateStateSnapshotSameFork_finalClosePrunesTheInboundHeadWithOneStorageClear() public {
        _openChannel(CHANNEL_A, _privateKeys());
        bytes32 openInboundHash = diamond.getChannelBalance(CHANNEL_A).latestInboundMessageBlockHash;
        bytes32 headInboundHash = keccak256(abi.encode(_deposit(CHANNEL_A, ALICE_PK, 5)));

        vm.recordLogs();
        _closeChannel(CHANNEL_A);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        uint256 clearCount;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] != StateChannelManagerEvents.ChannelStorageCleared.selector) continue;
            clearCount += 1;
            assertEq(abi.decode(logs[i].data, (bytes32)), headInboundHash, "the close names the snapshot head");
        }
        assertEq(clearCount, 1, "one storage clear");
        assertFalse(diamond.hasInboundMessageBlock(CHANNEL_A, headInboundHash), "head pruned");
        assertFalse(diamond.hasInboundMessageBlock(CHANNEL_A, openInboundHash), "below the head pruned");
    }

    function test_updateStateSnapshotSameFork_finalClosePaysTheResidualToAddressZero() public {
        _openChannel(CHANNEL_A, _privateKeys());
        _deposit(CHANNEL_A, ALICE_PK, 5);
        ExitChannel memory residual = ExitChannel({participant: address(0), balance: Balance({amount: 5, data: ""})});

        vm.expectCall(address(consumerFacet), abi.encodeCall(AConsumerFacet.withdraw, (residual)), 1);
        vm.recordLogs();
        _closeChannel(CHANNEL_A);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(diamond.getChannelBalance(CHANNEL_A).totalWithdrawals.amount, 5, "the residual is withdrawn");
        Balance[] memory updates = _withdrawalUpdates(logs, CHANNEL_A);
        assertEq(updates.length, 2, "the outbound update, then the residual");
        assertEq(updates[1].amount, 5, "the last update carries the residual");
    }

    function test_updateStateSnapshotSameFork_finalCloseWithAnExitPaysTheExitThenTheResidual() public {
        _openChannel(CHANNEL_A, _privateKeys());
        _deposit(CHANNEL_A, ALICE_PK, 5);
        address alice = vm.addr(ALICE_PK);
        MessageBlock[] memory outbound = _exitBlock(CHANNEL_A, alice, 3);
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(CHANNEL_A, new address[](0), _privateKeys(), outbound);

        vm.expectCall(address(consumerFacet), abi.encodeCall(AConsumerFacet.withdraw, (_exit(alice, 3))), 1);
        vm.expectCall(address(consumerFacet), abi.encodeCall(AConsumerFacet.withdraw, (_exit(address(0), 2))), 1);
        vm.recordLogs();
        diamond.updateStateSnapshotSameFork(CHANNEL_A, proofs, snapshots, outbound);

        ChannelBalance memory balance = diamond.getChannelBalance(CHANNEL_A);
        assertEq(balance.totalWithdrawals.amount, 5, "the exit and the residual are withdrawn");
        Balance[] memory updates = _withdrawalUpdates(vm.getRecordedLogs(), CHANNEL_A);
        assertEq(updates.length, 2, "the outbound update, then the residual");
        assertEq(updates[0].amount, 3, "the outbound range pays the exit first");
        assertEq(updates[1].amount, 5, "the residual is what the exit left");
    }

    function test_updateStateSnapshotSameFork_finalCloseAfterAnEarlierExitPaysWhatIsLeft() public {
        _openChannel(CHANNEL_A, _privateKeys());
        _deposit(CHANNEL_A, ALICE_PK, 5);
        address alice = vm.addr(ALICE_PK);
        address[] memory participants = new address[](2);
        participants[0] = alice;
        participants[1] = vm.addr(BOB_PK);
        MessageBlock[] memory outbound = _exitBlock(CHANNEL_A, alice, 3);
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(CHANNEL_A, participants, _privateKeys(), outbound);
        diamond.updateStateSnapshotSameFork(CHANNEL_A, proofs, snapshots, outbound);

        vm.expectCall(address(consumerFacet), abi.encodeCall(AConsumerFacet.withdraw, (_exit(address(0), 2))), 1);
        _closeChannel(CHANNEL_A);

        assertEq(diamond.getChannelBalance(CHANNEL_A).totalWithdrawals.amount, 5, "the earlier exit and the residual");
    }

    function test_updateStateSnapshotSameFork_finalCloseThatExitsEveryDepositPaysNoResidual() public {
        _openChannel(CHANNEL_A, _privateKeys());
        _deposit(CHANNEL_A, ALICE_PK, 5);
        address alice = vm.addr(ALICE_PK);
        MessageBlock[] memory outbound = _exitBlock(CHANNEL_A, alice, 5);
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(CHANNEL_A, new address[](0), _privateKeys(), outbound);

        vm.expectCall(address(consumerFacet), abi.encodeWithSelector(AConsumerFacet.withdraw.selector), 1);
        vm.expectCall(address(consumerFacet), abi.encodeCall(AConsumerFacet.withdraw, (_exit(alice, 5))), 1);
        vm.recordLogs();
        diamond.updateStateSnapshotSameFork(CHANNEL_A, proofs, snapshots, outbound);

        assertEq(diamond.getChannelBalance(CHANNEL_A).totalWithdrawals.amount, 5);
        Balance[] memory updates = _withdrawalUpdates(vm.getRecordedLogs(), CHANNEL_A);
        assertEq(updates.length, 1, "only the outbound update");
        assertEq(updates[0].amount, 5);
    }

    function test_updateStateSnapshotSameFork_replayedFundedCloseDoesNotPayTheResidualAgain() public {
        _openChannel(CHANNEL_A, _privateKeys());
        _deposit(CHANNEL_A, ALICE_PK, 5);
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(CHANNEL_A, new address[](0), _privateKeys());
        diamond.updateStateSnapshotSameFork(CHANNEL_A, proofs, snapshots, new MessageBlock[](0));

        vm.expectCall(address(consumerFacet), abi.encodeWithSelector(AConsumerFacet.withdraw.selector), 0);
        vm.expectRevert();
        diamond.updateStateSnapshotSameFork(CHANNEL_A, proofs, snapshots, new MessageBlock[](0));

        assertEq(diamond.getChannelBalance(CHANNEL_A).totalWithdrawals.amount, 5, "the residual was paid once");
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
        _openChannel(CHANNEL_A, _privateKeys());
        _deposit(CHANNEL_A, ALICE_PK, 5);
        StateSnapshot memory current = diamond.getStateSnapshot(CHANNEL_A);
        ChannelBalance memory balance = diamond.getChannelBalance(CHANNEL_A);
        // the reduced fork's genesis: nobody left, the deposit counted at its inbound head
        StateSnapshot memory genesis;
        genesis.snapshotData = current.snapshotData;
        genesis.snapshotData.participants = new address[](0);
        genesis.snapshotData.originForkId = current.forkId;
        genesis.snapshotData.latestInboundMessageBlockHash = balance.latestInboundMessageBlockHash;
        genesis.snapshotData.latestInboundMessageBlockHeight = balance.latestInboundMessageBlockHeight;
        genesis.forkId = keccak256(abi.encode(genesis.snapshotData));
        bytes memory proxyCode = address(diamond).code;
        vm.etch(address(diamond), type(ReducedForkSeeder).runtimeCode);
        genesis.timestamp = ReducedForkSeeder(address(diamond)).seedReducedFork(CHANNEL_A, genesis.forkId);
        vm.etch(address(diamond), proxyCode);
        ExitChannel memory residual = ExitChannel({participant: address(0), balance: Balance({amount: 5, data: ""})});

        vm.expectCall(address(consumerFacet), abi.encodeCall(AConsumerFacet.withdraw, (residual)), 1);
        diamond.updateStateSnapshotFork(CHANNEL_A, genesis, new MessageBlock[](0));

        (bool open,) = diamond.isChannelOpen(CHANNEL_A);
        assertFalse(open, "the adopted fork closes the channel");
        assertEq(diamond.getChannelBalance(CHANNEL_A).totalWithdrawals.amount, 5, "the residual is withdrawn");
    }

    function test_updateStateSnapshotSameFork_openChannelKeepsItsCustody() public {
        _openChannel(CHANNEL_A, _privateKeys());
        _deposit(CHANNEL_A, ALICE_PK, 5);
        address[] memory participants = new address[](2);
        participants[0] = vm.addr(ALICE_PK);
        participants[1] = vm.addr(BOB_PK);
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(CHANNEL_A, participants, _privateKeys());

        vm.expectCall(address(consumerFacet), abi.encodeWithSelector(AConsumerFacet.withdraw.selector), 0);
        diamond.updateStateSnapshotSameFork(CHANNEL_A, proofs, snapshots, new MessageBlock[](0));

        assertEq(diamond.getChannelBalance(CHANNEL_A).totalWithdrawals.amount, 0);
    }

    function test_lifecycleEvents_reconstructPagedOpenChannelRegistry() public {
        vm.recordLogs();
        _openThreeChannels();
        _closeChannel(CHANNEL_B);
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
        _openChannel(CHANNEL_A, _privateKeys());
        bytes32 headInboundHash = keccak256(abi.encode(_deposit(CHANNEL_A, ALICE_PK, 5)));
        MessageBlock[] memory outbound = _exitBlock(CHANNEL_A, vm.addr(ALICE_PK), 3);
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(CHANNEL_A, new address[](0), _privateKeys(), outbound);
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
        uint256[] memory pks = _privateKeys();
        _openChannel(CHANNEL_A, pks);
        _openChannel(CHANNEL_B, pks);
        _openChannel(CHANNEL_C, pks);
    }

    function _closeChannel(bytes32 channelId) internal {
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(channelId, new address[](0), _privateKeys());
        diamond.updateStateSnapshotSameFork(channelId, proofs, snapshots, new MessageBlock[](0));
        (bool open,) = diamond.isChannelOpen(channelId);
        assertFalse(open);
    }

    function _deposit(bytes32 channelId, uint256 pk, uint256 amount)
        internal
        returns (MessageBlock memory messageBlock)
    {
        JoinChannel[] memory joins = new JoinChannel[](1);
        joins[0] = JoinChannel({
            channelId: channelId,
            participant: vm.addr(pk),
            deadlineTimestamp: block.timestamp + 1 days,
            balance: Balance({amount: amount, data: ""})
        });
        vm.prank(address(diamond));
        (messageBlock,,) = diamond.depositAssetsComposable(joins, true);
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

    function _privateKeys() internal pure returns (uint256[] memory pks) {
        pks = new uint256[](2);
        pks[0] = ALICE_PK;
        pks[1] = BOB_PK;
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
}
