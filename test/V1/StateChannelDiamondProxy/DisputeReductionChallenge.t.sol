pragma solidity ^0.8.8;

import {ChallengePeriodConsumerFacet} from "../harness/ChallengePeriodConsumerFacet.sol";
import {DisputeLifecycleStaging} from "../harness/DisputeLifecycleStaging.sol";
import {ErrorDisputeChallengePeriodExpired} from "../../../contracts/V1/StateChannelDiamondProxy/Errors.sol";
import "../../../contracts/V1/types/DataTypes.sol";

/// B commits the reduced result of the window staged in `DisputeLifecycleStaging` with a running challenge period, and C
/// challenges it in the period's last second. The recomputation decides: a wrong result is replaced and its reducer
/// slashed, a correct one stays and the challenger is slashed. D is slashed before, by the kill of its dispute.
// test naming: test_<behavior>
contract DisputeReductionChallengeTest is DisputeLifecycleStaging {
    bytes32 internal constant WRONG_FORK = keccak256("a fork the disputes do not reduce to");

    /// the staged `Window`, encoded: solc cannot copy a dispute out of storage
    bytes internal encodedWindow;
    /// what the surviving disputes reduce to
    Successor internal correct;

    function setUp() public {
        Window memory w = _stageWindow(false, false);
        encodedWindow = abi.encode(w);
        vm.etch(address(consumerFacet), address(new ChallengePeriodConsumerFacet()).code);
        vm.warp(w.killPeriodEnd);
        correct = _successorOf(w, _disputes(w.first, w.second), w.genesisBase);
    }

    function test_aChallengeOfAWrongReductionSlashesTheReducerAndReplacesTheResult() public {
        _commitAsB(WRONG_FORK);

        _challengeAsC();

        _assertSlashedNextToD(B_KEY);
        _assertReducedResult(correct.genesis.forkId, block.timestamp - diamond.getEvidenceTime(), C_KEY);
        _assertDisputesSurvive();
    }

    // no second challenge period: the replaced result takes no further challenge and is adopted in the same second
    function test_theResultOfASuccessfulChallengeIsFinalAtOnce() public {
        _commitAsB(WRONG_FORK);
        assertFalse(
            diamond.isReduceChallengePeriodExpired(MATH_CHANNEL, _window().forkId), "premise: B's result is not final"
        );

        _challengeAsC();

        assertTrue(
            diamond.isReduceChallengePeriodExpired(MATH_CHANNEL, _window().forkId), "the replaced result is final"
        );
        vm.expectRevert(
            abi.encodeWithSelector(ErrorDisputeChallengePeriodExpired.selector, block.timestamp, block.timestamp)
        );
        _challengeAs(A_KEY);
        _adopt(correct);
        assertEq(diamond.getStateSnapshot(MATH_CHANNEL).forkId, correct.genesis.forkId, "the correct fork is adopted");
        assertFalse(_isSlashedOnMathChannel(A_KEY), "the refused challenge costs A nothing");
    }

    function test_aChallengeOfACorrectReductionSlashesTheChallengerAndKeepsTheResult() public {
        uint256 committedAt = vm.getBlockTimestamp();
        _commitAsB(correct.genesis.forkId);

        _challengeAsC();

        _assertSlashedNextToD(C_KEY);
        _assertReducedResult(correct.genesis.forkId, committedAt, B_KEY);
        _assertDisputesSurvive();
    }

    // ---- staging ----

    function _window() private view returns (Window memory) {
        return abi.decode(encodedWindow, (Window));
    }

    /// B commits `reducedForkId`; time moves to the last second of its challenge period
    function _commitAsB(bytes32 reducedForkId) private {
        vm.prank(vm.addr(B_KEY));
        ChallengePeriodConsumerFacet(address(diamond))
            .commitChallengeableResult(MATH_CHANNEL, _window().forkId, reducedForkId);
        vm.warp(vm.getBlockTimestamp() + diamond.getEvidenceTime() - 1);
    }

    function _challengeAsC() private {
        _challengeAs(C_KEY);
    }

    function _challengeAs(uint256 challengerPk) private {
        vm.prank(vm.addr(challengerPk));
        diamond.challengeDisputeReduction(
            _disputes(_window().first, _window().second),
            _window().genesisBase.latestStateSnapshot,
            _window().genesisBase.encodedLatestState,
            new MessageBlock[](0)
        );
    }

    /// `pk` is slashed after D, and nobody else
    function _assertSlashedNextToD(uint256 pk) private view {
        address[] memory slashed = diamond.getOnChainSlashedParticipants(MATH_CHANNEL);
        assertEq(slashed.length, 2, "one new slash");
        assertEq(slashed[0], vm.addr(D_KEY), "D's slash from the kill");
        assertEq(slashed[1], vm.addr(pk), "the challenge's slash");
    }

    function _assertReducedResult(bytes32 reducedForkId, uint256 timestamp, uint256 reducerPk) private view {
        (bytes32 storedForkId, uint256 storedTimestamp, address reducer) =
            diamond.getReducedResult(MATH_CHANNEL, _window().forkId);
        assertEq(storedForkId, reducedForkId, "the stored fork");
        assertEq(storedTimestamp, timestamp, "the start of its challenge period");
        assertEq(reducer, vm.addr(reducerPk), "its reducer");
    }

    function _assertDisputesSurvive() private view {
        assertTrue(_isDisputeSurviving(diamond, _window().first), "A's dispute stays");
        assertTrue(_isDisputeSurviving(diamond, _window().second), "B's dispute stays");
    }
}
