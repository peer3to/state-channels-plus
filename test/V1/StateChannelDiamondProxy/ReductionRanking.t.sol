pragma solidity ^0.8.8;

import {ReductionStaging} from "../harness/ReductionStaging.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/DisputeTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// Reduction combines the submitted views (plan "Combining views in reduction"): the highest final block (the first
/// block of a view's last milestone, or the anchor block when that run holds the same-fork anchor) by
/// `(inboundHeight, height)`; among the views whose last run holds a final block at that pair, the highest tip by
/// `(inboundHeight, height)`; then the lower block hash. Inbound height takes precedence in both comparisons, the
/// number of retained blocks has no weight, and every input order selects the same block (each case is reduced in
/// every order).
// test naming: test_<behavior>
contract ReductionRankingTest is ReductionStaging {
    function setUp() public {
        _stageGenesisChannel();
    }

    // ---- the ranking keys, in order ----

    // the final block's inbound height outranks its block height
    function test_aFinalBlockAtAHigherInboundHeightOutranksAHigherFinalBlock() public view {
        History memory trunk = _history(1, 30, keccak256("block 0"), TRUNK, _flat(1));
        // X consumes a JOIN at 35 (inbound 2); Y stays at inbound 1 and runs much further
        History memory x = _branch(trunk, 31, 45, X, _raised(1, 2, 35));
        History memory y = _branch(trunk, 31, 70, Y, _flat(1));

        Block memory selected = _reducedBlock(_pair(_view(alice, x, 40, 45), _view(bob, y, 60, 70)));

        _assertSelected(selected, x, 45, "final (2, 40) outranks final (1, 60): X's tip");
        assertEq(selected.inboundHeight, 2, "the selected tip is at the JOIN");
    }

    // at an equal final inbound height the higher final block wins, even against a higher tip
    function test_atAnEqualFinalInboundHeightTheHigherFinalBlockWinsOverAHigherTip() public view {
        History memory trunk = _history(1, 30, keccak256("block 0"), TRUNK, _flat(1));
        History memory x = _branch(trunk, 31, 55, X, _flat(1));
        History memory y = _branch(trunk, 31, 80, Y, _flat(1));

        Block memory selected = _reducedBlock(_pair(_view(alice, x, 50, 55), _view(bob, y, 40, 80)));

        _assertSelected(selected, x, 55, "final 50 outranks final 40; Y's tail does not hold X's block 50");
    }

    // two views on one final block; the tip's inbound height outranks its block height
    function test_atAnEqualFinalBlockTheTipAtAHigherInboundHeightOutranksAHigherTip() public view {
        History memory trunk = _history(1, 40, keccak256("block 0"), TRUNK, _flat(1));
        History memory x = _branch(trunk, 41, 45, X, _raised(1, 2, 43));
        History memory y = _branch(trunk, 41, 60, Y, _flat(1));

        Block memory selected = _reducedBlock(_pair(_view(alice, x, 40, 45), _view(bob, y, 40, 60)));

        _assertSelected(selected, x, 45, "tip (2, 45) outranks tip (1, 60)");
    }

    // two views on one final block and one tip inbound height; the higher tip block wins
    function test_atAnEqualFinalBlockAndTipInboundHeightTheHigherTipWins() public view {
        History memory trunk = _history(1, 40, keccak256("block 0"), TRUNK, _flat(1));
        History memory x = _branch(trunk, 41, 45, X, _flat(1));
        History memory y = _branch(trunk, 41, 60, Y, _flat(1));

        Block memory selected = _reducedBlock(_pair(_view(alice, x, 40, 45), _view(bob, y, 40, 60)));

        _assertSelected(selected, y, 60, "tip (1, 60) outranks tip (1, 45)");
    }

    // two tips at one pair on one final block; the lower block hash wins
    function test_atAnEqualTipPairTheLowerTipHashWins() public view {
        History memory trunk = _history(1, 40, keccak256("block 0"), TRUNK, _flat(1));
        History memory x = _branch(trunk, 41, 50, X, _flat(1));
        History memory y = _branch(trunk, 41, 50, Y, _flat(1));
        History memory lower = _hashOf(x, 50) < _hashOf(y, 50) ? x : y;

        Block memory selected = _reducedBlock(_pair(_view(alice, x, 40, 50), _view(bob, y, 40, 50)));

        _assertSelected(selected, lower, 50, "the tie at (1, 50) goes to the lower block hash");
    }

    // conflicting final blocks tied on their pair; the final with the lower hash carries the lower tip, so a
    // fold that broke the final tie by hash before comparing tips would select it
    function test_conflictingFinalBlocksTiedOnTheirPairSelectTheHigherTipBeforeAnyHash() public view {
        History memory trunk = _history(1, 39, keccak256("block 0"), TRUNK, _flat(1));
        // two candidate branches from block 40; the one whose block 40 hashes lower gets the shorter tail
        History memory probeX = _branch(trunk, 40, 40, X, _flat(1));
        History memory probeY = _branch(trunk, 40, 40, Y, _flat(1));
        (bytes32 lowSalt, bytes32 highSalt) = _hashOf(probeX, 40) < _hashOf(probeY, 40) ? (X, Y) : (Y, X);
        History memory lowFinal = _branch(trunk, 40, 45, lowSalt, _flat(1));
        History memory highFinal = _branch(trunk, 40, 60, highSalt, _flat(1));
        assertLt(uint256(_hashOf(lowFinal, 40)), uint256(_hashOf(highFinal, 40)), "premise: the lower final hash");

        Block memory selected = _reducedBlock(_pair(_view(alice, lowFinal, 40, 45), _view(bob, highFinal, 40, 60)));

        _assertSelected(selected, highFinal, 60, "the higher tip at the tied final pair, not the lower final hash");
    }

    // three views; the order they are folded in does not change the selected block
    function test_threeViewsSelectTheSameBlockInEveryInputOrder() public view {
        History memory trunk = _history(1, 30, keccak256("block 0"), TRUNK, _flat(1));
        History memory x = _branch(trunk, 31, 50, X, _raised(1, 2, 45));
        History memory y = _branch(trunk, 31, 90, Y, _flat(1));

        Block memory selected =
            _reducedBlock(_triple(_view(alice, x, 46, 48), _view(bob, x, 20, 50), _view(carol, y, 35, 90)));

        _assertSelected(selected, x, 50, "final (2, 46), continued by the view holding it to 50");
    }

    // ---- combining views ----

    // final 20 / tip 100 with final 30 / tip 50 selects final 30 and tip 100 when the exact block 30 is in the
    // first view's tail
    function test_aHigherFinalBlockInsideAnotherViewsTailSelectsThatViewsTip() public view {
        History memory chain = _history(1, 100, keccak256("block 0"), TRUNK, _flat(1));

        Block memory selected = _reducedBlock(_pair(_view(alice, chain, 20, 100), _view(bob, chain, 30, 50)));

        _assertSelected(selected, chain, 100, "final 30 from one view, the continuation to 100 from the other");
    }

    // a view whose tail does not hold the exact higher final block is not a continuation of it
    function test_aTailWithoutTheExactHigherFinalBlockIsNotSelected() public view {
        History memory trunk = _history(1, 25, keccak256("block 0"), TRUNK, _flat(1));
        History memory x = _branch(trunk, 26, 100, X, _flat(1));
        History memory y = _branch(trunk, 26, 50, Y, _flat(1));

        Block memory selected = _reducedBlock(_pair(_view(alice, x, 20, 100), _view(bob, y, 30, 50)));

        _assertSelected(selected, y, 50, "X's block 30 is not Y's final block 30");
    }

    // identical views reduce to their common tip
    function test_identicalViewsReduceToTheirCommonTip() public view {
        History memory chain = _history(1, 60, keccak256("block 0"), TRUNK, _flat(1));
        Dispute memory first = _view(alice, chain, 20, 60);
        Dispute memory second = _view(bob, chain, 20, 60);

        _assertSelected(_reducedBlock(_pair(first, second)), chain, 60, "the common tip");
        _assertSelected(_reducedBlock(_single(first)), chain, 60, "the same block as the view alone");
    }

    // block zero is a final point; a view from it continues a higher final block it holds
    function test_genesisFinalPointsRankBelowAHigherFinalBlockTheirTailHolds() public view {
        History memory chain = _genesisHistory(20, TRUNK, _flat(0));
        History memory other = _branch(chain, 8, 30, X, _flat(0));

        // both from block zero: the highest tip
        _assertSelected(
            _reducedBlock(_pair(_view(alice, chain, 0, 12), _view(bob, chain, 0, 20))), chain, 20, "from block zero"
        );
        // block 10 outranks block zero; the view from block zero holds it and continues to 20
        _assertSelected(
            _reducedBlock(_triple(_view(alice, chain, 0, 20), _view(bob, chain, 10, 15), _view(carol, other, 0, 30))),
            chain,
            20,
            "final 10, continued from block zero's view; the branch from block 8 does not hold it"
        );
    }

    // in the run holding the same-fork anchor the anchor block is the final point; a run wholly below the
    // anchor has none and is not ranked
    function test_theAnchorBlockIsTheFinalPointOfTheRunHoldingIt() public {
        History memory chain = _history(1, 12, keccak256("block 0"), TRUNK, _flat(0));
        History memory other = _branch(chain, 4, 4, X, _flat(0));
        _seedAnchor(5);

        // without the anchor the other run's block 4 would outrank block 3
        _assertSelected(
            _reducedBlock(_pair(_view(alice, chain, 3, 8), _view(bob, other, 4, 4))),
            chain,
            8,
            "the run below the anchor has no final point"
        );
        // final 7 outranks the anchor block 5; the run holding the anchor holds 7 and continues to 12
        _assertSelected(
            _reducedBlock(_pair(_view(alice, chain, 3, 12), _view(bob, chain, 7, 9))),
            chain,
            12,
            "final 7, continued by the run holding the anchor"
        );
    }

    // the number of retained blocks and milestones has no weight
    function test_retainedBlockCountHasNoWeight() public view {
        History memory chain = _history(1, 61, keccak256("block 0"), TRUNK, _flat(1));
        Dispute memory long = _disputeBy(alice, _three(_slice(chain, 2, 4), _slice(chain, 6, 9), _slice(chain, 10, 60)));
        Dispute memory short = _view(bob, chain, 58, 61);

        _assertSelected(_reducedBlock(_pair(long, short)), chain, 61, "the short view's tip");
    }
}
