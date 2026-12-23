pragma solidity ^0.8.8;

import {ReductionStaging} from "../harness/ReductionStaging.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/DisputeTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// A timeout targets the missing next block at `(latestBlock.inboundHeight, latestBlock.height + 1)` (plan "Conflict
/// proofs, slashing and reduction"). Reduction selects the lowest timeout pair, inbound height first, among the
/// histories that extend the winning final block, and skips disputes without a timeout. Proven finality at the timeout's pair or a higher pair refutes the timeout (kills the
/// dispute and slashes its submitter); finality at a lower inbound height never does, whatever its block height. The
/// plan's example: block 50 at inbound 9, block 51 consumes a JOIN and reaches inbound 10, so the timeout targets
/// block 52 at inbound 10.
// test naming: test_<behavior>
contract TimeoutPairOrderingTest is ReductionStaging {
    function setUp() public {
        _stageGenesisChannel();
    }

    // ---- selection in the reduction fold ----

    // the lowest pair wins with inbound height first: (9, 61) is below (10, 52). Both histories extend block 50
    function test_theLowestTimeoutPairIsSelectedInboundHeightFirst() public view {
        History memory joined = _joinAtFiftyOne();
        History memory before = _branch(joined, 51, 60, X, _flat(9));
        Dispute memory atTen = _timeoutView(alice, joined, 50, 51, carol);
        Dispute memory atNine = _timeoutView(bob, before, 50, 60, dave);

        Timeout memory selected = _reducedTimeout(_pair(atTen, atNine));

        assertEq(selected.participant, dave, "(9, 61) is below (10, 52)");
        assertEq(selected.blockHeight, 61, "the selected timeout's height");
    }

    // at one inbound height the lower block height wins
    function test_atAnEqualTimeoutInboundHeightTheLowerHeightIsSelected() public view {
        History memory chain = _history(40, 60, keccak256("block 39"), TRUNK, _flat(10));
        Dispute memory early = _timeoutView(alice, chain, 50, 51, carol);
        Dispute memory late = _timeoutView(bob, chain, 50, 54, dave);

        Timeout memory selected = _reducedTimeout(_pair(late, early));

        assertEq(selected.participant, carol, "(10, 52) is below (10, 55)");
        assertEq(selected.blockHeight, 52, "the selected timeout's height");
    }

    // two timeouts at one pair select the same timeout in either input order
    function test_timeoutsAtOnePairSelectTheSameTimeoutInEitherOrder() public view {
        History memory joined = _joinAtFiftyOne();
        Dispute memory first = _timeoutView(alice, joined, 50, 51, carol);
        Dispute memory second = _timeoutView(bob, joined, 50, 51, dave);

        // asserts the same selection in both orders
        Timeout memory selected = _reducedTimeout(_pair(first, second));

        assertEq(selected.blockHeight, 52, "one of the two timeouts at (10, 52)");
        assertTrue(selected.participant == carol || selected.participant == dave, "a submitted timeout");
    }

    // two timeouts at one pair: the lower timeout hash wins in either input order, whichever dispute carries it
    function test_atOnePairTheTimeoutWithTheLowerHashIsSelected() public view {
        History memory joined = _joinAtFiftyOne();
        Dispute memory first = _timeoutView(alice, joined, 50, 51, carol);
        Dispute memory second = _timeoutView(bob, joined, 50, 51, dave);

        for (uint256 i = 0; i < 2; i++) {
            bool isSecondLower = i == 1;
            // the minimum timestamp is free: it moves the second timeout's hash below or above the first's
            while ((_timeoutHash(second) < _timeoutHash(first)) != isSecondLower) {
                second.input.timeout.minTimeStamp++;
            }

            Timeout memory selected = _reducedTimeout(_pair(first, second));

            assertEq(selected.participant, isSecondLower ? dave : carol, "the lower hash wins");
        }
    }

    function _timeoutHash(Dispute memory dispute) private pure returns (bytes32) {
        return keccak256(abi.encode(dispute.input.timeout));
    }

    // disputes without a timeout are skipped by the fold: they neither take nor reset the selection, also
    // when their latest block is at a lower pair
    function test_disputesWithoutATimeoutAreSkippedInTheFold() public view {
        History memory joined = _joinAtFiftyOne();
        History memory before = _history(40, 45, keccak256("block 39"), X, _flat(9));
        Dispute memory timedOut = _timeoutView(alice, joined, 50, 51, carol);
        Dispute memory lowerWithout = _view(bob, before, 41, 42);
        Dispute memory higherWithout = _view(dave, joined, 49, 51);

        Timeout memory selected = _reducedTimeout(_triple(lowerWithout, timedOut, higherWithout));

        assertEq(selected.participant, carol, "the only timeout is selected");
        assertEq(selected.blockHeight, 52, "its height");
    }

    // a fold of disputes without timeouts selects none
    function test_aFoldWithoutTimeoutsSelectsNone() public view {
        History memory joined = _joinAtFiftyOne();

        Timeout memory selected = _reducedTimeout(_pair(_view(alice, joined, 50, 51), _view(bob, joined, 45, 50)));

        assertEq(selected.participant, address(0), "no timeout");
    }

    // ---- only a history that extends the winning final block contributes a timeout ----

    // blocks 1..6 are shared. A signed two blocks 7: one finalized through 11 and pruned below it, one that consumes
    // a JOIN and carries the timeout at 8. That history does not hold final block 11: its timeout does not count
    function test_aTimeoutOnAPrunedBranchOfTheFinalHistoryIsIgnored() public view {
        (Dispute memory finalView, Dispute memory prunedBranch) = _prunedBranchTimeout();

        ReduceOutput memory reduced = _reducedInEveryOrder(_pair(prunedBranch, finalView));

        assertEq(reduced.latestBlock.transaction.header.transactionCnt, 12, "the final history continues");
        assertEq(reduced.timeout.participant, address(0), "no eligible timeout: nobody is timed out");
        assertEq(reduced.slashedParticipants.length, 0, "losing is no offense");
    }

    // the eligible timeout is taken although the ignored one is at a lower pair
    function test_anEligibleTimeoutIsSelectedOverALowerIneligibleOne() public view {
        History memory trunk = _history(1, 6, keccak256("block 0"), TRUNK, _flat(1));
        History memory x = _branch(trunk, 7, 12, X, _flat(1));
        History memory y = _branch(trunk, 7, 7, Y, _flat(1));
        Dispute memory eligible = _timeoutView(bob, x, 11, 12, dave);
        Dispute memory ineligible = _timeoutView(carol, y, 6, 7, bob);

        Timeout memory selected = _reducedTimeout(_pair(ineligible, eligible));

        assertEq(selected.participant, dave, "(1, 8) is lower, but not on the winning history");
        assertEq(selected.blockHeight, 13, "the eligible timeout's height");
    }

    // a history with a lower final point holds the winning final block in its tail
    function test_aTimeoutOfACompatibleTailWithALowerFinalPointIsEligible() public view {
        History memory chain = _history(1, 12, keccak256("block 0"), TRUNK, _flat(1));
        Dispute memory lowerFinal = _timeoutView(alice, chain, 5, 12, carol);
        Dispute memory higherFinal = _view(bob, chain, 11, 11);

        Timeout memory selected = _reducedTimeout(_pair(lowerFinal, higherFinal));

        assertEq(selected.participant, carol, "block 11 is in its tail");
        assertEq(selected.blockHeight, 13, "the selected timeout's height");
    }

    // a tail that ends below the winning final block does not hold it, also on the same chain
    function test_aTimeoutOfATailBelowTheWinningFinalBlockIsIgnored() public view {
        History memory chain = _history(1, 12, keccak256("block 0"), TRUNK, _flat(1));

        Timeout memory selected =
            _reducedTimeout(_pair(_timeoutView(alice, chain, 5, 9, carol), _view(bob, chain, 11, 12)));

        assertEq(selected.participant, address(0), "block 10 was produced");
    }

    // two final blocks at one pair with different hashes: the one under the selected tip wins, and the timeout of the
    // other history is ignored
    function test_atAnEqualFinalPairOnlyTheWinningHashContributesATimeout() public view {
        History memory trunk = _history(1, 10, keccak256("block 0"), TRUNK, _flat(1));
        History memory x = _branch(trunk, 11, 12, X, _flat(1));
        History memory y = _branch(trunk, 11, 15, Y, _flat(1));
        Dispute memory losing = _timeoutView(alice, x, 11, 12, carol);

        ReduceOutput memory reduced = _reducedInEveryOrder(_pair(losing, _view(bob, y, 11, 15)));
        assertEq(keccak256(abi.encode(reduced.latestBlock)), _hashOf(y, 15), "the higher tip wins");
        assertEq(reduced.timeout.participant, address(0), "the height matches, the hash does not");

        reduced = _reducedInEveryOrder(_pair(losing, _timeoutView(bob, y, 11, 15, dave)));
        assertEq(reduced.timeout.participant, dave, "the winning history's own timeout");
    }

    // a JOIN raises the final point: (2, 8) wins over (1, 20). The other history's timeout at (1, 22) is lower, and
    // ignored
    function test_aTimeoutBelowAFinalPointThatConsumedAJoinIsIgnored() public view {
        History memory trunk = _history(1, 6, keccak256("block 0"), TRUNK, _flat(1));
        History memory joined = _branch(trunk, 7, 9, X, _flat(2));
        History memory without = _branch(trunk, 7, 21, Y, _flat(1));

        ReduceOutput memory reduced = _reducedInEveryOrder(
            _pair(_timeoutView(alice, without, 20, 21, carol), _timeoutView(bob, joined, 8, 9, dave))
        );

        assertEq(keccak256(abi.encode(reduced.latestBlock)), _hashOf(joined, 9), "inbound height first");
        assertEq(reduced.timeout.participant, dave, "(2, 10) is the only eligible timeout");
    }

    // histories that share the winning final block and diverge above it: both timeouts are eligible, the lowest pair
    // is taken
    function test_historiesDivergingAboveTheSharedFinalBlockBothContributeTimeouts() public view {
        History memory trunk = _history(1, 6, keccak256("block 0"), TRUNK, _flat(1));
        Dispute memory longer = _timeoutView(alice, _branch(trunk, 7, 9, X, _flat(1)), 6, 9, carol);
        Dispute memory shorter = _timeoutView(bob, _branch(trunk, 7, 7, Y, _flat(1)), 6, 7, dave);

        ReduceOutput memory reduced = _reducedInEveryOrder(_pair(longer, shorter));

        assertEq(reduced.latestBlock.transaction.header.transactionCnt, 9, "the higher tip");
        assertEq(reduced.timeout.participant, dave, "(1, 8) is below (1, 10)");
    }

    // equal final pairs and equal tip pairs: the lower tip hash selects the winning final block, and with it the timeout
    function test_atEqualFinalAndTipPairsTheTimeoutFollowsTheLowerTipHash() public view {
        History memory trunk = _history(1, 10, keccak256("block 0"), TRUNK, _flat(1));
        History memory x = _branch(trunk, 11, 12, X, _flat(1));
        History memory y = _branch(trunk, 11, 12, Y, _flat(1));
        bool isXWinning = _hashOf(x, 12) < _hashOf(y, 12);

        ReduceOutput memory reduced =
            _reducedInEveryOrder(_pair(_timeoutView(alice, x, 11, 12, carol), _timeoutView(bob, y, 11, 12, dave)));

        assertEq(keccak256(abi.encode(reduced.latestBlock)), _hashOf(isXWinning ? x : y, 12), "the lower tip hash");
        assertEq(reduced.timeout.participant, isXWinning ? carol : dave, "the winning history's timeout");
    }

    // the holder of the winning final block has no timeout, a tail that holds it has one, and a third history times out
    // at a lower pair without holding it
    function test_amongThreeHistoriesOnlyTheCompatibleTailContributesItsTimeout() public view {
        History memory trunk = _history(1, 6, keccak256("block 0"), TRUNK, _flat(1));
        History memory x = _branch(trunk, 7, 12, X, _flat(1));
        History memory y = _branch(trunk, 7, 7, Y, _flat(1));

        Timeout memory selected = _reducedTimeout(
            _triple(_view(alice, x, 11, 11), _timeoutView(bob, x, 5, 12, dave), _timeoutView(carol, y, 6, 7, bob))
        );

        assertEq(selected.participant, dave, "block 11 is in B's tail, not in C's");
        assertEq(selected.blockHeight, 13, "the eligible timeout's height");
    }

    // ---- with a same-fork anchor ----

    // a run wholly below the anchor has no final point: its timeout is ignored
    function test_aTimeoutOfARunBelowTheAnchorIsIgnored() public {
        History memory chain = _history(1, 12, keccak256("block 0"), TRUNK, _flat(0));
        History memory other = _branch(chain, 4, 4, X, _flat(0));
        _seedAnchor(5);

        ReduceOutput memory reduced =
            _reducedInEveryOrder(_pair(_timeoutView(bob, other, 3, 4, carol), _view(alice, chain, 3, 8)));

        assertEq(reduced.latestBlock.transaction.header.transactionCnt, 8, "the run that holds the anchor wins");
        assertEq(reduced.timeout.participant, address(0), "(0, 5) is below the anchor");
    }

    // the anchor block is inside the run: the run's timeout counts, alone and next to a higher final block it holds
    function test_aTimeoutOfARunThatHoldsTheAnchorIsEligible() public {
        History memory chain = _history(1, 12, keccak256("block 0"), TRUNK, _flat(0));
        _seedAnchor(5);
        Dispute memory holdsAnchor = _timeoutView(alice, chain, 3, 9, carol);

        assertEq(_reducedTimeout(_single(holdsAnchor)).participant, carol, "final point: the anchor block");
        assertEq(
            _reducedTimeout(_pair(holdsAnchor, _view(bob, chain, 7, 7))).participant, carol, "block 7 is in the run"
        );
    }

    // ---- the ignored timeout is not refuted ----

    // The finality of the winning history does not refute the ignored timeout: it is at a lower inbound height. The
    // anchor is seeded: on the chain a snapshot post must consume every inbound block, so after the JOIN no post lands
    // at inbound 1. An anchor above the dispute's height would also let `DisputeStateProofBelowOnChainAnchor` kill it.
    function test_theIgnoredTimeoutOfAPrunedBranchIsNotRefuted() public {
        (, Dispute memory prunedBranch) = _prunedBranchTimeout();
        harness.seedSnapshot(
            CHANNEL, _snapshotAt(11, genesisData.participants, keccak256(abi.encode("inbound", uint256(1))), 1)
        );
        _commit(prunedBranch);
        _apply(
            prunedBranch,
            DisputeFraudProofType.TimeoutSupersededByFinalState,
            _supersededProof(forkId, new MilestoneProof[](0), new StateSnapshot[](0))
        );
        _assertRejected(prunedBranch);
    }

    // ---- refutation by proven finality ----

    // finality at a higher block height but a lower inbound height is not a higher pair. The anchor is seeded, as in
    // `test_theIgnoredTimeoutOfAPrunedBranchIsNotRefuted`: no snapshot post lands there after the JOIN
    function test_finalityAtALowerInboundHeightDoesNotRefuteATimeoutWhateverItsHeight() public {
        Dispute memory dispute = _timeoutAgainstAnchor(60, 9);
        _assertRejected(dispute);
    }

    // finality exactly at the timeout's pair refutes it
    function test_finalityAtTheTimeoutsPairRefutesIt() public {
        Dispute memory dispute = _timeoutAgainstAnchor(52, 10);
        _assertKilled(dispute);
    }

    // finality at a higher inbound height refutes the timeout even at a lower block height
    function test_finalityAtAHigherInboundHeightRefutesTheTimeoutAtALowerHeight() public {
        Dispute memory dispute = _timeoutAgainstAnchor(40, 11);
        _assertKilled(dispute);
    }

    // a walked final proof at (1, 20) does not refute a timeout at (2, 16)
    function test_aFinalProofBelowTheTimeoutsInboundHeightDoesNotRefuteIt() public {
        (MilestoneProof[] memory milestones, StateSnapshot[] memory snapshots) = _finalAtTwentyAfterCarolsJoin();
        Dispute memory dispute = _timeoutView(alice, _history(14, 15, keccak256("block 13"), X, _flat(2)), 14, 15, bob);
        _commit(dispute);

        _apply(
            dispute,
            DisputeFraudProofType.TimeoutSupersededByFinalState,
            _supersededProof(forkId, milestones, snapshots)
        );

        _assertRejected(dispute);
    }

    // the same walked final proof at (1, 20) refutes a timeout at (1, 16)
    function test_aFinalProofAboveTheTimeoutsPairRefutesIt() public {
        (MilestoneProof[] memory milestones, StateSnapshot[] memory snapshots) = _finalAtTwentyAfterCarolsJoin();
        Dispute memory dispute = _timeoutView(alice, _history(14, 15, keccak256("block 13"), X, _flat(1)), 14, 15, bob);
        _commit(dispute);

        _apply(
            dispute,
            DisputeFraudProofType.TimeoutSupersededByFinalState,
            _supersededProof(forkId, milestones, snapshots)
        );

        _assertKilled(dispute);
    }

    // an honest timeout dispute can lose the reduction to a side history that a colluding set finalized: A's final
    // point 14 and its tail up to the JOIN (inbound 2, block 15) lose to final block 20 at inbound 1. Losing is no
    // offense: the side history's finality refutes no timeout at inbound 2, and A keeps its seat
    function test_anHonestTimeoutDisputeThatLosesToAFinalSideHistoryIsNotKilledNorItsSubmitterSlashed() public {
        (MilestoneProof[] memory sideMilestones, StateSnapshot[] memory sideSnapshots) = _finalAtTwentyAfterCarolsJoin();
        History memory honestChain = _history(14, 15, keccak256("block 13"), X, _raised(1, 2, 15));
        Dispute memory honest = _timeoutView(alice, honestChain, 14, 15, dave);
        _commit(honest);

        ReduceOutput memory reduced = _reducedInEveryOrder(_pair(honest, _disputeBy(bob, sideMilestones)));
        Block memory selected = reduced.latestBlock;
        assertEq(selected.transaction.header.transactionCnt, 20, "the final side history wins the reduction");
        assertEq(selected.inboundHeight, 1, "it never consumed the JOIN of A's tail");
        assertEq(reduced.timeout.participant, address(0), "the losing history's timeout does not count");

        _apply(
            honest,
            DisputeFraudProofType.TimeoutSupersededByFinalState,
            _supersededProof(forkId, sideMilestones, sideSnapshots)
        );
        _assertRejected(honest);
    }
}
