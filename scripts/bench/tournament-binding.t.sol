// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.34;

// Routing experiment only. Uses the SDK Math harness, synthetic signed states and a fixed assignment.
// Run alongside the gas fixture at the revision in tournament-gas.md.
import {DiamondHarness} from "./V1/harness/DiamondHarness.sol";
import {MathState} from "../contracts/V1/examples/MathStateMachine/MathStateMachine.sol";
import {AConsumerFacet} from "../contracts/V1/StateChannelDiamondProxy/AConsumerFacet.sol";
import {StateChannelManagerInterface as Manager} from "../contracts/V1/StateChannelManagerInterface.sol";
import "../contracts/V1/types/DataTypes.sol";
import "../contracts/V1/types/ProofTypes.sol";
import {MESSAGE_TYPE_EXIT} from "../contracts/V1/types/MessageTypeHashes.sol";

library Trial {
    struct Data {
        bytes32 opening;
        bytes32 source;
        bool used;
        mapping(bytes32 => uint256) credits;
        mapping(bytes32 => uint256) receipts;
    }

    function data() internal pure returns (Data storage d) {
        bytes32 slot = keccak256("test.poker.tournament.context");
        assembly { d.slot := slot }
    }
}

contract TrialConsumer is AConsumerFacet {
    bytes32 immutable expected;

    constructor(bytes32 assignment) {
        expected = assignment;
    }

    function openAssigned(OpenChannelConfirmation calldata signedTerms) external {
        Trial.Data storage d = Trial.data();
        require(!d.used && keccak256(signedTerms.encodedOpenChannel) == expected, "assignment");
        d.used = true;
        d.opening = abi.decode(signedTerms.encodedOpenChannel, (OpenChannel)).channelId;
        Manager(address(this)).open(signedTerms);
        delete d.opening;
    }

    function openChannelGenesis(JoinChannel[] memory joins, bytes memory)
        external
        pure
        override
        returns (bytes memory)
    {
        MathState memory state;
        state.participants = new address[](joins.length);
        state.balances = new uint256[](joins.length);
        for (uint256 i; i < joins.length; i++) {
            state.participants[i] = joins[i].participant;
            state.balances[i] = joins[i].balance.amount;
            state.number += joins[i].balance.amount;
        }
        return abi.encode(state);
    }

    function deposit(JoinChannel memory j) external view override onlySelf returns (bool) {
        return j.channelId != 0 && Trial.data().opening == j.channelId;
    }

    function withdraw(ExitChannel memory e) external override onlySelf returns (bool) {
        Trial.Data storage d = Trial.data();
        require(d.source != 0, "missing source");
        // Deliberately ignore the arbitrary label in Balance.data.
        d.credits[d.source] += e.balance.amount;
        d.receipts[d.source]++;
        return true;
    }

    function receipts(bytes32 channel) external view returns (uint256) {
        return Trial.data().receipts[channel];
    }

    function recorded(bytes32 channel) external view returns (uint256) {
        return Trial.data().credits[channel];
    }
}

contract TrialAdapter {
    address immutable stock;

    constructor(address facet) {
        stock = facet;
    }

    fallback() external {
        require(
            msg.sig == Manager.updateStateSnapshotSameFork.selector
                || msg.sig == Manager.updateStateSnapshotFork.selector
        );
        Trial.Data storage d = Trial.data();
        require(d.source == 0);
        d.source = abi.decode(msg.data[4:36], (bytes32));
        (bool ok, bytes memory reason) = stock.delegatecall(msg.data);
        if (!ok) assembly { revert(add(reason, 32), mload(reason)) }
        delete d.source;
    }
}

contract TournamentBinding is DiamondHarness {
    bytes32 constant TABLE = bytes32(uint256(1));
    bytes32 constant LABEL = bytes32(uint256(2));
    TrialConsumer app;

    function terms(uint256 stack) internal view returns (OpenChannelConfirmation memory) {
        uint256[] memory amounts = new uint256[](2);
        amounts[0] = stack;
        amounts[1] = 10000;
        return _openChannelConfirmation(TABLE, _twoPartyPrivateKeys(), amounts);
    }

    function setUp() public {
        vm.warp(1800000000);
        Manager base = deployDiamond();
        TrialAdapter adapter =
            new TrialAdapter(base.facetAddressForSelector(Manager.updateStateSnapshotSameFork.selector));
        TrialConsumer hook = new TrialConsumer(keccak256(terms(10000).encodedOpenChannel));
        deployedDiamond = Manager(
            vm.deployCode(
                "StateChannelManagerProxy.sol:StateChannelManagerProxy",
                abi.encode(
                    address(stateMachine),
                    base.facetAddressForSelector(Manager.uploadDispute.selector),
                    base.facetAddressForSelector(Manager.challengeDisputeReduction.selector),
                    address(fraudProofFacet),
                    base.facetAddressForSelector(Manager.applyDisputeFraudProofs.selector),
                    address(adapter),
                    base.facetAddressForSelector(Manager.joinChannel.selector),
                    base.facetAddressForSelector(Manager.verifyMilestones.selector),
                    address(utilityFacet),
                    address(hook),
                    P2P_TIME,
                    0,
                    0,
                    0,
                    0,
                    MAX_CHANNEL_PARTICIPANTS
                )
            )
        );
        app = TrialConsumer(address(deployedDiamond));
    }

    function testOpeningAndSource() public {
        OpenChannelConfirmation memory right = terms(10000);
        OpenChannelConfirmation memory wrong = terms(9999);
        vm.expectRevert("assignment");
        app.openAssigned(wrong);
        vm.expectRevert();
        deployedDiamond.open(right);
        app.openAssigned(right);
        vm.warp(block.timestamp + 2);
        uint256[] memory keys = _twoPartyPrivateKeys();
        ExitChannel memory e = ExitChannel(vm.addr(keys[0]), Balance(20000, abi.encode(LABEL)));
        MessageBlock[] memory blocks = new MessageBlock[](1);
        blocks[0].blockHeight = 1;
        blocks[0].totalBalance.amount = 20000;
        blocks[0].messages = new Message[](1);
        blocks[0].messages[0] = Message(MESSAGE_TYPE_EXIT, e.participant, e.balance, abi.encode(e));
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshotWithOutbound(TABLE, new address[](0), keys, blocks);
        deployedDiamond.updateStateSnapshotSameFork(TABLE, proofs, snapshots, blocks);
        assertEq(deployedDiamond.getOpenChannelCount(), 0);
        assertEq(app.recorded(TABLE), 20000);
        assertEq(app.recorded(LABEL), 0);
        vm.expectRevert("assignment");
        app.openAssigned(right);
        vm.expectRevert();
        deployedDiamond.updateStateSnapshotSameFork(TABLE, proofs, snapshots, blocks);
        assertEq(app.recorded(TABLE), 20000);
    }

    function testBustThenCloseWithoutBustedSigner() public {
        app.openAssigned(terms(10000));
        vm.warp(block.timestamp + 2);
        uint256[] memory keys = _twoPartyPrivateKeys();
        address[] memory survivor = new address[](1);
        survivor[0] = vm.addr(keys[0]);
        MessageBlock[] memory blocks = new MessageBlock[](1);
        ExitChannel memory bust = ExitChannel(vm.addr(keys[1]), Balance(0, abi.encode(uint256(7), uint256(5000))));
        blocks[0].blockHeight = 1;
        blocks[0].messages = new Message[](1);
        blocks[0].messages[0] = Message(MESSAGE_TYPE_EXIT, bust.participant, bust.balance, abi.encode(bust));
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) =
            _makeSameForkSnapshotWithOutbound(TABLE, survivor, keys, blocks);
        deployedDiamond.updateStateSnapshotSameFork(TABLE, proofs, snapshots, blocks);
        assertEq(app.receipts(TABLE), 1);
        assertEq(app.recorded(TABLE), 0);
        assertEq(deployedDiamond.getStateSnapshot(TABLE).snapshotData.participants.length, 1);

        // Only the surviving player signs the subsequent ordinary close.
        vm.warp(block.timestamp + 2);
        uint256[] memory lastKey = new uint256[](1);
        lastKey[0] = keys[0];
        ExitChannel memory winner = ExitChannel(survivor[0], Balance(20000, abi.encode(LABEL)));
        blocks[0].previousBlockHash =
        deployedDiamond.getStateSnapshot(TABLE).snapshotData.latestOutboundMessageBlockHash;
        blocks[0].blockHeight = 2;
        blocks[0].totalBalance.amount = 20000;
        blocks[0].messages[0] = Message(MESSAGE_TYPE_EXIT, winner.participant, winner.balance, abi.encode(winner));
        (proofs, snapshots) = _makeSameForkSnapshotWithOutbound(TABLE, new address[](0), lastKey, blocks);
        deployedDiamond.updateStateSnapshotSameFork(TABLE, proofs, snapshots, blocks);
        assertEq(deployedDiamond.getOpenChannelCount(), 0);
        assertEq(app.recorded(TABLE), 20000);
        assertEq(app.receipts(TABLE), 2);
    }
}
