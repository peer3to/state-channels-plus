pragma solidity ^0.8.8;

import {StateProofStaging} from "../harness/StateProofStaging.sol";
import {BlockTransitionStaging} from "../harness/BlockTransitionStaging.sol";
import {DisputeInvalidBlockInStateProofApplyFraudProof} from "../../../contracts/V1/types/DisputeFraudProofTypes.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/DisputeTypes.sol";
import "../../../contracts/V1/types/FraudProofTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// A finalized hop block's `inboundHeight` must match the inbound message the chain verified for its hop (plan
/// "Conflict proofs, slashing and reduction"): an inflated block field, or a snapshot claiming an inbound height the
/// chain does not hold, fails the hop and the dispute carrying it is killed, so the claimed height never ranks in
/// reduction. The chain anchor is this fork's snapshot at 5 {A, B} with no inbound consumed.
// test naming: test_<behavior>
contract HopInboundHeightValidityTest is StateProofStaging {
    function setUp() public {
        _stageGenesisChannel();
        _seedAnchor(5);
    }

    // the walk rejects a hop block whose inbound height is above its verified inbound message
    function test_aHopBlockClaimingAHigherInboundHeightFailsTheWalk() public view {
        (MilestoneProof memory honest, StateSnapshot memory snapshot) = _hopToSevenClaiming(0);
        (MilestoneProof memory inflated,) = _hopToSevenClaiming(1);

        assertTrue(_walk(_one(honest), _entries(snapshot)).valid, "control: the hop at its inbound height walks");
        assertFalse(_walk(_one(inflated), _entries(snapshot)).valid, "the inflated hop block fails the walk");
    }

    // the walk rejects a hop whose snapshot claims an inbound height the chain does not hold for its inbound
    // hash, also when the block field agrees with the snapshot
    function test_aHopSnapshotClaimingAnInboundHeightTheChainDoesNotHoldFailsTheWalk() public {
        (, bytes32 joinHash) = _seedJoin(bytes32(0), 1, carol);
        uint256[] memory signers = _signers(ALICE_KEY, BOB_KEY, CAROL_KEY);
        StateSnapshot memory stored = _snapshotAt(7, _set(alice, bob, carol), joinHash, 1);
        StateSnapshot memory claimed = _snapshotAt(7, _set(alice, bob, carol), joinHash, 2);

        assertTrue(_walk(_one(_hopRun(stored, 1, signers)), _entries(stored)).valid, "control: the stored height walks");
        assertFalse(
            _walk(_one(_hopRun(claimed, 1, signers)), _entries(claimed)).valid,
            "inbound height 2 for an inbound block stored at height 1 fails the walk"
        );
    }

    // an inflated hop would outrank an honest view in reduction; its dispute is killed at that hop, so only
    // the honest view remains to be reduced
    function test_aDisputeWithAnInflatedHopInboundHeightIsKilledBeforeItCanOutrankAnHonestView() public {
        (MilestoneProof memory inflated, StateSnapshot memory snapshot) = _hopToSevenClaiming(1);
        Dispute memory lying = _disputeBy(bob, _one(inflated));
        Dispute memory honest = _dispute(_one(_run(5, 6, keccak256("block 4"), _signers(ALICE_KEY))));
        Dispute[] memory both = new Dispute[](2);
        both[0] = honest;
        both[1] = lying;
        assertEq(harness.reduce(both).latestBlock.inboundHeight, 1, "premise: the inflated view would win the fold");
        _commit(honest);
        _commit(lying);

        _applyBy(alice, lying, DisputeFraudProofType.DisputeInvalidStateProof, _invalidStep(_entries(snapshot), 0));

        assertEq(harness.survivingCount(CHANNEL, forkId), 1, "the inflated dispute is killed");
        assertTrue(harness.isSlashed(CHANNEL, bob), "its submitter is slashed");
        assertFalse(harness.isSlashed(CHANNEL, alice), "the challenger keeps its seat");
        Dispute[] memory survivors = new Dispute[](1);
        survivors[0] = honest;
        ReduceOutput memory reduced = harness.reduce(survivors);
        assertEq(reduced.latestBlock.transaction.header.transactionCnt, 10, "the honest view's tip");
        assertEq(reduced.latestBlock.inboundHeight, 0, "at the verified inbound height");
    }
}

/// Every other block's `inboundHeight` must equal the inbound height of the snapshot its replay rebuilds: a block
/// that commits its honest snapshot but claims another inbound height fails replay, so the invalid-transition proof
/// slashes its author and kills a dispute that carries it.
// test naming: test_<behavior>
contract ReplayedBlockInboundHeightValidityTest is BlockTransitionStaging {
    function setUp() public {
        _stageHonestBlockOne();
    }

    // the honest block, at its snapshot's inbound height, is no invalid transition
    function test_aBlockAtItsSnapshotsInboundHeightIsNoInvalidTransition() public {
        _applyFraudProofAs(vm.addr(C_KEY), _invalidTransitionProof(_blockOne(false), _blockZero(), mathGenesis));

        assertFalse(_isSlashedOnMathChannel(A_KEY), "the honest author keeps its seat");
        assertTrue(_isSlashedOnMathChannel(C_KEY), "the false proof costs its submitter");
    }

    // a block claiming an inbound height its snapshot does not hold is an invalid transition of its author
    function test_aBlockClaimingAnotherInboundHeightThanItsSnapshotSlashesItsAuthor() public {
        _applyFraudProofAs(vm.addr(C_KEY), _invalidTransitionProof(_blockOne(true), _blockZero(), mathGenesis));

        assertTrue(_isSlashedOnMathChannel(A_KEY), "the author of the inflated block is slashed");
        assertFalse(_isSlashedOnMathChannel(C_KEY), "the prover keeps its seat");
    }

    // a dispute whose tail carries that block is killed through the invalid-block proof
    function test_aDisputeCarryingABlockWithAnotherInboundHeightIsKilled() public {
        SignedBlock memory inflated = _blockOne(true);
        Dispute memory dispute = _uploadMathDispute(B_KEY, _genesisRunTo(mathGenesis, inflated));
        DisputeFraudProof[] memory proofs = new DisputeFraudProof[](1);
        proofs[0] = DisputeFraudProof({
            proofType: DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof,
            slashes: _toSet(vm.addr(B_KEY)),
            dispute: dispute,
            encodedProof: abi.encode(
                DisputeInvalidBlockInStateProofApplyFraudProof({
                    fraudProof: _invalidTransitionProof(inflated, _blockZero(), mathGenesis), blockIndex: 1
                })
            )
        });

        vm.prank(vm.addr(C_KEY));
        diamond.applyDisputeFraudProofs(proofs);

        assertFalse(_isDisputeSurviving(diamond, dispute), "the dispute is killed");
        assertTrue(_isSlashedOnMathChannel(B_KEY), "its submitter is slashed");
        assertFalse(_isSlashedOnMathChannel(C_KEY), "the challenger keeps its seat");
    }
}
