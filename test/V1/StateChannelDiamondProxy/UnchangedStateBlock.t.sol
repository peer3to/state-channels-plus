pragma solidity ^0.8.8;

import {BlockTransitionStaging} from "../harness/BlockTransitionStaging.sol";
import {MathStateMachine} from "../../../contracts/V1/examples/MathStateMachine/MathStateMachine.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// A block must change the state: the next writer comes from the state, so the author of a block that changes nothing
/// would keep the turn and could stall the channel. Every block here commits exactly the snapshot its replay rebuilds,
/// so only that rule can make it invalid.
// test naming: test_<behavior>
contract UnchangedStateBlockTest is BlockTransitionStaging {
    function setUp() public {
        _stageHonestBlockOne();
    }

    function test_theAuthorOfABlockThatChangesNothingIsSlashed() public {
        _prove(_blockOneCalling(abi.encodeCall(MathStateMachine.getSum, ()), new MessageBlock[](0)));

        assertTrue(_isSlashedOnMathChannel(A_KEY), "the author is slashed");
        assertFalse(_isSlashedOnMathChannel(C_KEY), "the submitter keeps its seat");
    }

    // moving the turn is a change of the state, also when the numbers stay the same
    function test_aBlockThatOnlyMovesTheTurnIsValid() public {
        _prove(_blockOneCalling(abi.encodeCall(MathStateMachine.add, (0)), new MessageBlock[](0)));

        _assertProofRefused();
    }

    // the rule is about the whole block: the consumed top-up changes the state, and the chain bounds such blocks
    function test_aBlockWhoseOnlyChangeIsAConsumedInboundMessageIsValid() public {
        MessageBlock[] memory inbound = new MessageBlock[](1);
        inbound[0] = _joinOnChain(diamond, MATH_CHANNEL, A_KEY, _mathKeys(), 5, true);
        _prove(_blockOneCalling(abi.encodeCall(MathStateMachine.getSum, ()), inbound));

        _assertProofRefused();
    }

    /// A's block one with `data` and `inbound`, committing the snapshot its replay rebuilds
    function _blockOneCalling(bytes memory data, MessageBlock[] memory inbound) private returns (Block memory b) {
        b = abi.decode(honestBlockOne, (Block));
        b.transaction.body.data = data;
        b.messageBlocks = inbound;
        (StateSnapshot memory next,) = _fundedReplay(diamond, MATH_CHANNEL, mathGenesis, b);
        b.stateSnapshotHash = keccak256(abi.encode(next));
        b.inboundHeight = next.snapshotData.latestInboundMessageBlockHeight;
    }

    /// C applies the invalid-transition proof of A's block `b`
    function _prove(Block memory b) private {
        _applyFraudProofAs(vm.addr(C_KEY), _invalidTransitionProof(_signedBy(A_KEY, b), _blockZero(), mathGenesis));
    }

    function _assertProofRefused() private view {
        assertFalse(_isSlashedOnMathChannel(A_KEY), "the honest author keeps its seat");
        assertTrue(_isSlashedOnMathChannel(C_KEY), "the false proof costs its submitter");
    }
}
