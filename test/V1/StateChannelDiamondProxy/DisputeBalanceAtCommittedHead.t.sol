pragma solidity ^0.8.8;

import {StateProofStaging} from "../harness/StateProofStaging.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/DisputeTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// The balance counter judges the dispute's withdrawals at the outbound head its latest snapshot commits to. A's
/// dispute ends at outbound height 5 with 20 of 100 withdrawn. The chain is at that head, below it, or on a successor
/// fork at outbound height 7 with 30 withdrawn: blocks 6 (4) and 7 (6) are then the evidence. Without evidence that
/// links the two heads only the withdrawals are not judged: the deposits and the sum of the state still are.
// test naming: test_<behavior>
contract DisputeBalanceAtCommittedHeadTest is StateProofStaging {
    bytes32 internal constant HEAD_FIVE = keccak256("outbound block 5");
    MessageBlock internal six;
    MessageBlock internal seven;
    bytes32 internal deposit;

    function setUp() public {
        _stageGenesisChannel();
        deposit = harness.seedInboundBlock(CHANNEL, _joinBlock(bytes32(0), 1, alice, 100));
        six = _outboundBlock(HEAD_FIVE, 6, 4);
        seven = _outboundBlock(keccak256(abi.encode(six)), 7, 6);
    }

    // ---- the chain's outbound head is not above the committed one ----

    function test_atTheCommittedHeadAnHonestDisputeIsNotCountered() public {
        _seedChainHead(HEAD_FIVE, 5, 20);
        Dispute memory dispute = _challenge(20, 80, _noBlocks());
        _assertRejected(dispute);
    }

    function test_atTheCommittedHeadWithdrawalsBelowTheChainTotalAreCountered() public {
        _seedChainHead(HEAD_FIVE, 5, 20);
        Dispute memory dispute = _challenge(15, 85, _noBlocks());
        _assertKilled(dispute);
    }

    function test_atTheCommittedHeadAStateThatDoesNotConserveIsCountered() public {
        _seedChainHead(HEAD_FIVE, 5, 20);
        Dispute memory dispute = _challenge(20, 85, _noBlocks());
        _assertKilled(dispute);
    }

    function test_withdrawalsNotYetOnChainAreNotCountered() public {
        _seedChainHead(keccak256("outbound block 4"), 4, 12);
        Dispute memory dispute = _challenge(20, 80, _noBlocks());
        _assertRejected(dispute);
    }

    // ---- the chain's outbound head is above it: later withdrawals ----

    function test_laterWithdrawalsAloneAreNoFraud() public {
        _seedChainAtSeven();
        _challenge(20, 80, _inbound(six, seven));
        _assertUnproven();
    }

    function test_withdrawalsBelowTheTotalAtTheCommittedHeadAreFraudAfterLaterWithdrawals() public {
        _seedChainAtSeven();
        _challenge(15, 85, _inbound(six, seven));
        assertTrue(harness.isSlashed(CHANNEL, alice), "20 were withdrawn at outbound height 5");
        assertFalse(harness.isSlashed(CHANNEL, bob), "the challenger keeps its seat");
    }

    function test_aStateThatDoesNotConserveIsFraudAfterLaterWithdrawals() public {
        _seedChainAtSeven();
        _challenge(20, 85, _inbound(six, seven));
        assertTrue(harness.isSlashed(CHANNEL, alice), "100 != 20 + 85");
    }

    // one block pays several participants: each payment counts
    function test_everyMessageOfALaterBlockIsTakenOffTheTotal() public {
        six.messages = _messages(4, 6);
        _seedChainHead(keccak256(abi.encode(six)), 6, 30);
        _challenge(20, 80, _inbound(six));
        _assertUnproven();
    }

    function test_withdrawalsBelowTheTotalBeforeABlockOfSeveralMessagesAreFraud() public {
        six.messages = _messages(4, 6);
        _seedChainHead(keccak256(abi.encode(six)), 6, 30);
        _challenge(15, 85, _inbound(six));
        assertTrue(harness.isSlashed(CHANNEL, alice), "20 were withdrawn before block 6");
    }

    // ---- evidence that does not link both heads proves nothing about the withdrawals ----

    function test_missingBlocksProveNothing() public {
        _seedChainAtSeven();
        _challenge(20, 80, _noBlocks());
        _assertUnproven();
    }

    function test_noBlocksProveNothingAboutWithdrawalsBelowTheTotal() public {
        _seedChainAtSeven();
        _challenge(15, 85, _noBlocks());
        _assertUnproven();
    }

    function test_aRunWithoutItsLastBlockProvesNothing() public {
        _seedChainAtSeven();
        _challenge(15, 85, _inbound(six));
        _assertUnproven();
    }

    function test_aRunWithoutItsFirstBlockProvesNothing() public {
        _seedChainAtSeven();
        _challenge(15, 85, _inbound(seven));
        _assertUnproven();
    }

    function test_aRunPastTheChainHeadProvesNothing() public {
        _seedChainAtSeven();
        MessageBlock[] memory run = new MessageBlock[](3);
        run[0] = six;
        run[1] = seven;
        run[2] = _outboundBlock(keccak256(abi.encode(seven)), 8, 1);
        _challenge(15, 85, run);
        _assertUnproven();
    }

    // a linked run of other amounts ends at another hash than the chain's
    function test_anUnrelatedRunProvesNothing() public {
        _seedChainAtSeven();
        MessageBlock memory otherSix = _outboundBlock(HEAD_FIVE, 6, 0);
        _challenge(20, 80, _inbound(otherSix, _outboundBlock(keccak256(abi.encode(otherSix)), 7, 0)));
        _assertUnproven();
    }

    // the successor was reduced from another tail: its head has the dispute's height and another hash, so its 30
    // withdrawn say nothing about the dispute's 20
    function test_anotherHeadAtTheCommittedHeightProvesNothing() public {
        _seedChainHead(keccak256("another outbound block 5"), 5, 30);
        _challenge(20, 80, _noBlocks());
        _assertUnproven();
    }

    // ---- evidence that does not link both heads: the deposits and the sum of the state are judged ----

    function test_withoutBlocksAStateThatDoesNotConserveIsFraud() public {
        _seedChainAtSeven();
        _challenge(20, 85, _noBlocks());
        assertTrue(harness.isSlashed(CHANNEL, alice), "100 != 20 + 85");
        assertFalse(harness.isSlashed(CHANNEL, bob), "the challenger keeps its seat");
    }

    function test_withAPartialRunAStateThatDoesNotConserveIsFraud() public {
        _seedChainAtSeven();
        _challenge(20, 85, _inbound(six));
        assertTrue(harness.isSlashed(CHANNEL, alice), "100 != 20 + 85");
    }

    // in the kill period, against another head at the committed height
    function test_atAnotherHeadOfTheCommittedHeightAStateThatDoesNotConserveIsKilled() public {
        _seedChainHead(keccak256("another outbound block 5"), 5, 30);
        Dispute memory dispute = _challenge(20, 85, _noBlocks());
        _assertKilled(dispute);
    }

    // the state conserves the deposits it claims, but the chain took in 100
    function test_withoutBlocksDepositsTheChainNeverTookInAreFraud() public {
        _seedChainAtSeven();
        (StateSnapshot memory latest, bytes memory state) = _latest(20, 85);
        latest.snapshotData.totalDeposits.amount = 105;
        _challengeState(latest, state, _noBlocks());
        assertTrue(harness.isSlashed(CHANNEL, alice), "105 != 100");
    }

    // the close deleted the snapshot, the inbound blocks and the dispute windows: no proof acts on an honest dispute
    function test_aProofAfterTheChannelClosedSlashesNobody() public {
        _seedChainAtSeven();
        StateSnapshot memory none;
        harness.seedSnapshot(CHANNEL, none);
        deposit = keccak256("deleted inbound block");
        (StateSnapshot memory latest, bytes memory state) = _latest(20, 80);
        Dispute memory dispute = _dispute(_one(_hopRun(latest, 1, _signers(ALICE_KEY, BOB_KEY))));
        _apply(dispute, DisputeFraudProofType.DisputeInvalidBalanceInvariant, _balanceProof(latest, state, _noBlocks()));
        assertFalse(harness.isSlashed(CHANNEL, alice), "the disputer");
        assertFalse(harness.isSlashed(CHANNEL, bob), "the challenger");
    }

    // ---- staging ----

    /// B challenges A's committed dispute whose latest state has `withdrawn` and holds `held`, inside
    /// the window's kill period.
    function _challenge(uint256 withdrawn, uint256 held, MessageBlock[] memory laterBlocks)
        private
        returns (Dispute memory dispute)
    {
        (StateSnapshot memory latest, bytes memory state) = _latest(withdrawn, held);
        return _challengeState(latest, state, laterBlocks);
    }

    function _challengeState(StateSnapshot memory latest, bytes memory state, MessageBlock[] memory laterBlocks)
        private
        returns (Dispute memory dispute)
    {
        dispute = _dispute(_one(_hopRun(latest, 1, _signers(ALICE_KEY, BOB_KEY))));
        _commit(dispute);
        _apply(dispute, DisputeFraudProofType.DisputeInvalidBalanceInvariant, _balanceProof(latest, state, laterBlocks));
    }

    function _latest(uint256 withdrawn, uint256 held)
        private
        view
        returns (StateSnapshot memory latest, bytes memory state)
    {
        (latest, state) = _balanceSnapshot(9, deposit, 100, withdrawn, held);
        latest.snapshotData.latestOutboundMessageBlockHash = HEAD_FIVE;
        latest.snapshotData.latestOutboundMessageBlockHeight = 5;
    }

    function _assertUnproven() private view {
        assertFalse(harness.isSlashed(CHANNEL, alice), "the disputer is not slashed");
        assertTrue(harness.isSlashed(CHANNEL, bob), "the unproven allegation costs its sender");
        assertEq(harness.survivingCount(CHANNEL, forkId), 1, "the dispute stands");
    }

    /// the chain adopted a successor fork at outbound height 7 with 30 withdrawn
    function _seedChainAtSeven() private {
        _seedChainHead(keccak256(abi.encode(seven)), 7, 30);
    }

    function _seedChainHead(bytes32 outboundHash, uint256 outboundHeight, uint256 withdrawn) private {
        StateSnapshot memory chain = genesis;
        chain.snapshotData.latestOutboundMessageBlockHash = outboundHash;
        chain.snapshotData.latestOutboundMessageBlockHeight = outboundHeight;
        chain.snapshotData.totalWithdrawals.amount = withdrawn;
        if (outboundHeight > 5) chain.forkId = keccak256("successor fork");
        harness.seedAdoptedSnapshot(CHANNEL, chain);
    }

    function _outboundBlock(bytes32 previousHash, uint256 height, uint256 amount)
        private
        view
        returns (MessageBlock memory outbound)
    {
        outbound.previousBlockHash = previousHash;
        outbound.blockHeight = height;
        outbound.messages = new Message[](1);
        outbound.messages[0].participant = carol;
        outbound.messages[0].balance.amount = amount;
    }

    function _messages(uint256 first, uint256 second) private view returns (Message[] memory messages) {
        messages = new Message[](2);
        messages[0].participant = carol;
        messages[0].balance.amount = first;
        messages[1].participant = dave;
        messages[1].balance.amount = second;
    }

    function _noBlocks() private pure returns (MessageBlock[] memory) {
        return new MessageBlock[](0);
    }
}
