// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.34;

// Copy to test/tournament-gas.t.sol at cb539ec87270b5e552719a01fbe5ef63f13a4d87.
// forge test --offline --isolate --match-contract TournamentGas -vv
import {DiamondHarness} from "./V1/harness/DiamondHarness.sol";
import "../contracts/V1/types/DataTypes.sol";
import {MESSAGE_TYPE_EXIT} from "../contracts/V1/types/MessageTypeHashes.sol";
import "../contracts/V1/types/ProofTypes.sol";

contract TournamentGas is DiamondHarness {
    function setUp() public {
        vm.warp(1800000000);
        deployDiamond();
    }

    function _keys(uint256 group) internal pure returns (uint256[] memory keys) {
        keys = new uint256[](6);
        for (uint256 i; i < 6; ++i) {
            keys[i] = 1 + 6 * group + i;
        }
    }

    function _openData(uint256 id, uint256 group, uint256 stack) internal view returns (bytes memory) {
        uint256[] memory amounts = new uint256[](6);
        for (uint256 i; i < 6; ++i) {
            amounts[i] = stack;
        }
        return abi.encodeCall(
            deployedDiamond.open, (_openChannelConfirmation(keccak256(abi.encode(id)), _keys(group), amounts))
        );
    }

    function _snapshotData(uint256 id, uint256 seats) internal view returns (bytes memory) {
        address[] memory roster = new address[](seats);
        uint256[] memory keys = _keys(id);
        for (uint256 i; i < seats; ++i) {
            roster[i] = vm.addr(keys[i]);
        }
        bytes32 channel = keccak256(abi.encode(id));
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshot(channel, roster, keys);
        return abi.encodeCall(
            deployedDiamond.updateStateSnapshotSameFork, (channel, proofs, snapshots, new MessageBlock[](0))
        );
    }

    function _measure(string memory label, bytes memory payload) internal {
        (bool success,) = address(deployedDiamond).call(payload);
        uint256 measured = vm.lastCallGas().gasTotalUsed;
        require(success, label);
        emit log_named_uint(label, measured);
        emit log_named_uint("calldata bytes", payload.length);
    }

    function testSingle() public {
        _measure("open six", _openData(0, 0, 10000));
        vm.warp(block.timestamp + 2);
        _measure("snapshot to three", _snapshotData(0, 3));
        assertEq(
            deployedDiamond.getStateSnapshot(keccak256(abi.encode(uint256(0)))).snapshotData.participants.length, 3
        );
    }

    function _survivors(uint256 group) internal pure returns (uint256) {
        uint256[4] memory counts = [uint256(3), 5, 4, 6];
        return counts[group];
    }

    function _closeData(uint256 group, uint256 mode) internal view returns (bytes memory) {
        if (mode == 0) return _snapshotData(group, 0);
        bytes32 channel = keccak256(abi.encode(group));
        uint256[] memory keys = _keys(group);
        uint256 count = _survivors(group);
        MessageBlock[] memory outbound = new MessageBlock[](1);
        outbound[0].blockHeight = 1;
        outbound[0].totalBalance.amount = 60000;
        outbound[0].messages = new Message[](count);
        for (uint256 i; i < count; ++i) {
            bytes memory data;
            if (mode == 2) data = abi.encode(keccak256(abi.encode(group, i)));
            ExitChannel memory e = ExitChannel(vm.addr(keys[i]), Balance(60000 / count, data));
            outbound[0].messages[i] = Message(MESSAGE_TYPE_EXIT, e.participant, e.balance, abi.encode(e));
        }
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshotWithOutbound(channel, new address[](0), keys, outbound);
        return abi.encodeCall(deployedDiamond.updateStateSnapshotSameFork, (channel, proofs, snapshots, outbound));
    }

    function _reopenData(uint256 group) internal view returns (bytes memory) {
        uint256[] memory keys = _keys(group);
        uint256[] memory amounts = new uint256[](6);
        uint256 count = _survivors(group);
        for (uint256 i; i < 6; ++i) {
            if (i < count) {
                amounts[i] = 60000 / count;
            } else {
                keys[i] = group == 1 ? 1 : i - 2;
                amounts[i] = 20000;
            }
        }
        return abi.encodeCall(
            deployedDiamond.open, (_openChannelConfirmation(keccak256(abi.encode(group + 3)), keys, amounts))
        );
    }

    function _openBatch(uint256 size) internal {
        bytes[] memory starts = new bytes[](size);
        for (uint256 i; i < size; ++i) {
            starts[i] = _openData(i, i, 10000);
        }
        _measure("open batch", abi.encodeCall(deployedDiamond.multicall, (starts)));
        assertEq(deployedDiamond.getOpenChannelCount(), size);
    }

    function testOpen8() public {
        _openBatch(8);
    }

    function testOpen16() public {
        _openBatch(16);
    }

    function testOpen32() public {
        _openBatch(32);
    }

    function testSurvivorSnapshots() public {
        _openBatch(4);
        vm.warp(block.timestamp + 2);
        bytes[] memory updates = new bytes[](4);
        for (uint256 i; i < 4; ++i) {
            updates[i] = _snapshotData(i, _survivors(i));
        }
        _measure("four survivor snapshots, no opens", abi.encodeCall(deployedDiamond.multicall, (updates)));
        assertEq(deployedDiamond.getOpenChannelCount(), 4);
    }

    function testBatchWithExitMetadata() public {
        _batch(2);
    }

    function testBatch() public {
        _batch(0);
    }

    function testBatchWithExits() public {
        _batch(1);
    }

    function _batch(uint256 mode) internal {
        _openBatch(4);
        vm.warp(block.timestamp + 2);
        bytes[] memory calls = new bytes[](7);
        for (uint256 i; i < 4; ++i) {
            calls[i] = _closeData(i, mode);
        }
        for (uint256 i; i < 3; ++i) {
            calls[4 + i] = _reopenData(i + 1);
        }
        _measure(
            mode == 2
                ? "four closes with 18 exits (32B metadata) plus three opens"
                : mode == 1 ? "four closes with 18 exits plus three opens" : "four synthetic closes plus three opens",
            abi.encodeCall(deployedDiamond.multicall, (calls))
        );
        assertEq(deployedDiamond.getOpenChannelCount(), 3);
    }

    // One EXIT per bust, including one last bust posted with the first table's close.
    // Each separately posted removal is a new one-block milestone above the accepted anchor.
    function _result(uint256 group, uint256 members, bool closing) internal view returns (bytes memory) {
        bytes32 channel = keccak256(abi.encode(group));
        StateSnapshot memory current = deployedDiamond.getStateSnapshot(channel);
        uint256[] memory keys = _keys(group);
        uint256[] memory signing = new uint256[](members);
        address[] memory roster = new address[](closing ? 0 : members - 1);
        for (uint256 i; i < members; ++i) {
            signing[i] = keys[i];
            if (i < roster.length) roster[i] = vm.addr(keys[i]);
        }
        MessageBlock[] memory blocks = new MessageBlock[](1);
        blocks[0].previousBlockHash = current.snapshotData.latestOutboundMessageBlockHash;
        blocks[0].blockHeight = current.snapshotData.latestOutboundMessageBlockHeight + 1;
        blocks[0].timestamp = block.timestamp;
        blocks[0].totalBalance.amount = closing ? 60000 : 0;
        blocks[0].messages = new Message[](closing ? members : 1);
        for (uint256 j; j < blocks[0].messages.length; ++j) {
            uint256 idx = closing ? j : members - 1;
            uint256 chips = closing && idx < _survivors(group) ? 60000 / _survivors(group) : 0;
            ExitChannel memory e =
                ExitChannel(vm.addr(keys[idx]), Balance(chips, abi.encode(keccak256(abi.encode(group, idx)))));
            blocks[0].messages[j] = Message(MESSAGE_TYPE_EXIT, e.participant, e.balance, abi.encode(e));
        }
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshotWithOutbound(channel, roster, signing, blocks);
        return abi.encodeCall(deployedDiamond.updateStateSnapshotSameFork, (channel, proofs, snapshots, blocks));
    }

    function testRedrawAfterBustPosts() public {
        _withBusts(true);
    }

    function testSeparateCloses() public {
        _withBusts(false);
    }

    function _withBusts(bool combine) internal {
        _openBatch(4);
        uint256[4] memory remaining = [uint256(4), 5, 4, 6];
        for (uint256 table; table < 4; ++table) {
            for (uint256 members = 6; members > remaining[table]; --members) {
                vm.warp(block.timestamp + 1);
                _measure("bust", _result(table, members, false));
            }
        }
        vm.warp(block.timestamp + 1);
        uint256 offset = combine ? 4 : 0;
        bytes[] memory batch = new bytes[](offset + 3);
        for (uint256 i; i < 4; ++i) {
            bytes memory result = _result(i, remaining[i], true);
            if (combine) batch[i] = result;
            else _measure("separate close", result);
        }
        for (uint256 i; i < 3; ++i) {
            batch[offset + i] = _reopenData(i + 1);
        }
        _measure(
            combine ? "redraw after five bust posts" : "three opens after separate closes",
            abi.encodeCall(deployedDiamond.multicall, (batch))
        );
        assertEq(deployedDiamond.getOpenChannelCount(), 3);
        for (uint256 i = 4; i <= 6; i++) {
            StateSnapshot memory next = deployedDiamond.getStateSnapshot(keccak256(abi.encode(i)));
            assertEq(next.snapshotData.participants.length, 6);
            assertEq(next.snapshotData.totalDeposits.amount, i == 4 ? 80000 : i == 5 ? 100000 : 60000);
        }
    }
}
