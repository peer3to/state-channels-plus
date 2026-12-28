// @spec-test-coverage-ignore: shared Foundry staging for one dispute window's kill, reduction, adoption and cleanup on a deployed diamond, exercised by owning mapped test declarations
pragma solidity ^0.8.8;

import {BlockTransitionStaging} from "./BlockTransitionStaging.sol";
import {DisputeInvalidBlockStructure} from "../../../contracts/V1/types/DisputeFraudProofTypes.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/FraudProofTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// One dispute window on the Math channel {A, B, C, D}, driven through the diamond's public entry points:
/// - D uploads a dispute whose block one is not signed by its author; C kills it (D is slashed by the proof);
/// - A uploads a dispute listing D's slash; B joins the window with its own view (both views are block zero), and
///   optionally removes itself;
/// - optionally C uploads a dispute carrying the same unsigned block one, which nobody kills.
/// The kill period ends at `killPeriodEnd` after B's upload: the reduction's slash cutoff (records strictly before it)
/// and the successor genesis time; the chain permits the reduction from `killPeriodEnd`.
abstract contract DisputeLifecycleStaging is BlockTransitionStaging {
    struct Window {
        PostedBlockBase genesisBase;
        PostedBlockBase oneBase;
        bytes32 forkId;
        Dispute killed;
        Dispute first;
        Dispute second;
        /// C's invalid dispute, when staged
        Dispute invalid;
        uint256 killPeriodEnd;
    }

    /// The reduced successor: its genesis snapshot, state and the outbound block the adoption pays out.
    struct Successor {
        ReduceOutput reduced;
        StateSnapshot genesis;
        bytes encodedState;
        MessageBlock outbound;
    }

    function _stageWindow(bool withInvalidSurvivor, bool isSecondSelfRemoval) internal returns (Window memory w) {
        w.genesisBase = _openMathChannel();
        vm.warp(1_000_000);
        w.forkId = w.genesisBase.latestStateSnapshot.forkId;
        Block memory one;
        (one, w.oneBase) = _replayedBlock(A_KEY, w.genesisBase, 1);
        // block one carries B's signature while its header names A: an authenticity offense
        SignedBlock memory unsigned = _signedBy(B_KEY, one);

        w.killed = _uploadMathDispute(D_KEY, _genesisRunTo(w.genesisBase, unsigned));
        vm.warp(block.timestamp + 1);
        _killByStructure(C_KEY, w.killed);
        vm.warp(block.timestamp + 1);

        w.first.input.stateProof = _genesisProof(MATH_CHANNEL, w.genesisBase.latestStateSnapshot);
        w.first.input.onChainSlashes = _toSet(vm.addr(D_KEY));
        w.first = _uploadAs(A_KEY, w.first);
        vm.warp(block.timestamp + 1);
        w.second.input.stateProof = _genesisProof(MATH_CHANNEL, w.genesisBase.latestStateSnapshot);
        w.second.input.requireExistingDisputeWindow = true;
        if (isSecondSelfRemoval) w.second.input.selfRemovals = _toSet(vm.addr(B_KEY));
        w.second = _uploadAs(B_KEY, w.second);
        if (withInvalidSurvivor) {
            vm.warp(block.timestamp + 1);
            w.invalid = _uploadMathDispute(C_KEY, _genesisRunTo(w.genesisBase, unsigned));
        }
        w.killPeriodEnd = block.timestamp + diamond.getEvidenceTime();
    }

    /// A window a threshold-final upload closed after a kill, and the successor its final dispute selects.
    struct ThresholdFinalWindow {
        PostedBlockBase genesisBase;
        bytes32 forkId;
        /// D's dispute, killed by C (D is slashed)
        Dispute killed;
        /// C's dispute carrying the same unsigned block one, never killed: it stays surviving after the final upload
        Dispute earlier;
        /// A's dispute co-signed by B and C, the threshold without the slashed D
        Dispute last;
        Successor successor;
    }

    /// D uploads the unsigned block one and C kills it; C uploads the same unsigned block one; A uploads its genesis view
    /// listing D's slash, co-signed by B and C, which closes the window at once with A's output as the reduced result
    function _stageThresholdFinalWindow() internal returns (ThresholdFinalWindow memory w) {
        w.genesisBase = _openMathChannel();
        PostedBlockBase memory genesisBase = w.genesisBase;
        vm.warp(1_000_000);
        w.forkId = genesisBase.latestStateSnapshot.forkId;
        (Block memory one,) = _replayedBlock(A_KEY, genesisBase, 1);
        SignedBlock memory unsigned = _signedBy(B_KEY, one);

        w.killed = _uploadMathDispute(D_KEY, _genesisRunTo(genesisBase, unsigned));
        vm.warp(block.timestamp + 1);
        _killByStructure(C_KEY, w.killed);
        vm.warp(block.timestamp + 1);
        w.earlier = _uploadMathDispute(C_KEY, _genesisRunTo(genesisBase, unsigned));
        vm.warp(block.timestamp + 1);

        w.last.input.stateProof = _genesisProof(MATH_CHANNEL, genesisBase.latestStateSnapshot);
        w.last.input.onChainSlashes = _toSet(vm.addr(D_KEY));
        w.last.input.requireExistingDisputeWindow = true;
        w.last = _filledMathDispute(A_KEY, w.last);
        // the window's slash cutoff holds D's record before and after the upload: the output is the same
        Window memory reduced;
        reduced.forkId = w.forkId;
        reduced.killPeriodEnd = block.timestamp;
        w.successor = _successorOf(reduced, _disputes(w.last), genesisBase);
        w.last.outputSnapshotDataHash = w.successor.genesis.forkId;
        w.last = _uploadAs(A_KEY, w.last, _keys(B_KEY, C_KEY));
        assertEq(_reducedForkOf(w.forkId), w.successor.genesis.forkId, "premise: the upload is threshold-final");
    }

    /// A window after A signed two blocks one: `x`, which B holds, and `y`, which C holds with a timeout of B at block two.
    struct SplitWindow {
        bytes32 forkId;
        SignedBlock x;
        SignedBlock y;
        PostedBlockBase xBase;
        PostedBlockBase yBase;
        /// the base after B's block two on `x`
        PostedBlockBase twoBase;
        /// B's dispute: up to `x`, or with `x` finalized and pruned below final block two
        Dispute held;
        /// C's dispute: block zero and `y`, timing out B
        Dispute timedOut;
        uint256 killPeriodEnd;
    }

    /// B's history ends at `x`, or at its final block two (signed by all) with `isPruned`; `isTimeoutFirst` is the
    /// upload order
    function _stageSplitWindow(bool isPruned, bool isTimeoutFirst) internal returns (SplitWindow memory w) {
        PostedBlockBase memory genesisBase = _openMathChannel();
        w.forkId = genesisBase.latestStateSnapshot.forkId;
        Block memory one;
        (one, w.xBase) = _replayedBlock(A_KEY, genesisBase, 1);
        w.x = _signedBy(A_KEY, one);
        Block memory two;
        (two, w.twoBase) = _replayedBlock(B_KEY, w.xBase, 2);
        vm.warp(block.timestamp + 1);
        (one, w.yBase) = _replayedBlock(A_KEY, genesisBase, 1);
        w.y = _signedBy(A_KEY, one);

        w.held.input.stateProof = _genesisRunTo(genesisBase, w.x);
        if (isPruned) {
            w.held.input.stateProof.milestones[0].blockConfirmations = new BlockConfirmation[](1);
            uint256[] memory signers = _mathKeys();
            (signers[0], signers[1]) = (signers[1], signers[0]);
            w.held.input.stateProof.milestones[0].blockConfirmations[0] = _blockConfirmation(abi.encode(two), signers);
        }
        w.timedOut.input.stateProof = _genesisRunTo(genesisBase, w.y);
        w.timedOut.input.timeout.participant = vm.addr(B_KEY);
        w.timedOut.input.timeout.blockHeight = 2;
        if (isTimeoutFirst) w.timedOut = _uploadAs(C_KEY, w.timedOut);
        w.held = _uploadAs(B_KEY, w.held);
        if (!isTimeoutFirst) w.timedOut = _uploadAs(C_KEY, w.timedOut);
        w.killPeriodEnd = block.timestamp + diamond.getEvidenceTime();
    }

    /// the window of `_stageSplitWindow` reduced at its kill period end and adopted
    function _reduceSplitWindow(SplitWindow memory w, bool isTimeoutFirst) internal returns (Successor memory s) {
        vm.warp(w.killPeriodEnd);
        Dispute[] memory disputes = isTimeoutFirst ? _disputes(w.timedOut, w.held) : _disputes(w.held, w.timedOut);
        bytes32 latest = keccak256(abi.encode(diamond.reduce(disputes).latestBlock));
        PostedBlockBase memory base =
            latest == w.xBase.previousBlockHash ? w.xBase : latest == w.yBase.previousBlockHash ? w.yBase : w.twoBase;
        Window memory window;
        window.forkId = w.forkId;
        window.killPeriodEnd = w.killPeriodEnd;
        s = _finalize(window, disputes, base);
        _adopt(s);
    }

    /// late slashes of C at T + 1 and B at T + 2, the reduction at T + 2 (C and B stay seated, D departs), the adoption,
    /// then the successor's first same-fork post by A, B and C
    function _stageCleanedSuccessor()
        internal
        returns (Window memory w, Successor memory s, MilestoneProof[] memory postProof, StateSnapshot memory posted)
    {
        w = _stageWindow(false, false);
        vm.warp(w.killPeriodEnd + 1);
        _slashByDoubleSign(C_KEY, A_KEY);
        vm.warp(w.killPeriodEnd + 2);
        _slashByDoubleSign(B_KEY, A_KEY);
        s = _finalize(w, _disputes(w.first, w.second), w.genesisBase);
        _adopt(s);
        assertEq(diamond.getOnChainSlashedParticipants(MATH_CHANNEL).length, 3, "reduction and adoption keep records");
        StateSnapshot[] memory snapshots;
        (postProof, snapshots) = _postSameFork(_keys(A_KEY, B_KEY, C_KEY), _keys(A_KEY, B_KEY, C_KEY));
        posted = snapshots[0];
    }

    /// `challengerPk` proves block one of `dispute`'s last milestone is not authentic
    function _killByStructure(uint256 challengerPk, Dispute memory dispute) internal {
        DisputeFraudProof[] memory proofs = new DisputeFraudProof[](1);
        proofs[0] = DisputeFraudProof({
            proofType: DisputeFraudProofType.DisputeInvalidBlockStructure,
            slashes: _toSet(dispute.input.disputer),
            dispute: dispute,
            encodedProof: abi.encode(DisputeInvalidBlockStructure({blockIndex: 1}))
        });
        vm.prank(vm.addr(challengerPk));
        diamond.applyDisputeFraudProofs(proofs);
    }

    /// `dispute`, whose window expired, is invalid by its block one. Neither a proof of any type with data no handler
    /// can decode nor the valid structure proof reverts, kills or slashes anyone, `senderPk` included.
    function _assertDisputeProofsInert(uint256 senderPk, Dispute memory dispute) internal {
        uint256 slashCount = diamond.getOnChainSlashedParticipants(MATH_CHANNEL).length;
        DisputeFraudProof[] memory proofs = new DisputeFraudProof[](uint256(type(DisputeFraudProofType).max) + 1);
        for (uint256 i = 0; i < proofs.length; i++) {
            proofs[i] = DisputeFraudProof({
                proofType: DisputeFraudProofType(i),
                slashes: _toSet(dispute.input.disputer),
                dispute: dispute,
                encodedProof: hex"01"
            });
        }
        vm.prank(vm.addr(senderPk));
        diamond.applyDisputeFraudProofs(proofs);
        _killByStructure(senderPk, dispute);

        assertTrue(_isDisputeSurviving(diamond, dispute), "no kill in an expired window");
        assertEq(diamond.getOnChainSlashedParticipants(MATH_CHANNEL).length, slashCount, "no slash either");
    }

    /// `pk` signed two different blocks at one height of the channel's current fork; `submitterPk` proves it
    function _slashByDoubleSign(uint256 pk, uint256 submitterPk) internal {
        bytes32 forkId = diamond.getStateSnapshot(MATH_CHANNEL).forkId;
        BlockDoubleSignProof memory proof;
        proof.block1 = _makeSignedBlock(pk, MATH_CHANNEL, forkId, 99, 1, keccak256("block 98"));
        proof.block2 = _makeSignedBlock(pk, MATH_CHANNEL, forkId, 99, 2, keccak256("block 98"));
        _applyFraudProofAs(
            vm.addr(submitterPk),
            FraudProof({
                proofType: FraudProofType.BlockDoubleSign, slashes: _toSet(vm.addr(pk)), encodedProof: abi.encode(proof)
            })
        );
    }

    /// The successor `disputes` reduce to from the window's latest state `base`, as any peer computes it now.
    function _successorOf(Window memory w, Dispute[] memory disputes, PostedBlockBase memory base)
        internal
        returns (Successor memory s)
    {
        s.reduced = diamond.reduce(disputes);
        SnapshotData memory data;
        (data, s.encodedState, s.outbound) = diamond.reduceOutputToSnapshotData(
            w.forkId, s.reduced, base.latestStateSnapshot, base.encodedLatestState, new MessageBlock[](0)
        );
        s.genesis.snapshotData = data;
        s.genesis.forkId = keccak256(abi.encode(data));
        s.genesis.timestamp = w.killPeriodEnd;
    }

    /// `disputes` reduced from the latest state `base` they select and committed by A
    function _finalize(Window memory w, Dispute[] memory disputes, PostedBlockBase memory base)
        internal
        returns (Successor memory s)
    {
        s = _successorOf(w, disputes, base);
        vm.prank(vm.addr(A_KEY));
        diamond.reduceAndFinalize(
            disputes, base.latestStateSnapshot, base.encodedLatestState, new MessageBlock[](0), s.genesis.forkId
        );
    }

    /// the successor becomes the chain snapshot and its exits are paid
    function _adopt(Successor memory s) internal {
        MessageBlock[] memory outbound = new MessageBlock[](s.outbound.messages.length == 0 ? 0 : 1);
        if (outbound.length == 1) outbound[0] = s.outbound;
        diamond.updateStateSnapshotFork(MATH_CHANNEL, s.genesis, outbound);
    }

    /// a same-fork snapshot post of the current fork whose next set is `participantKeys`' addresses, signed by
    /// `signerKeys` (the current set and every joiner it consumes)
    function _postSameFork(uint256[] memory participantKeys, uint256[] memory signerKeys)
        internal
        returns (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots)
    {
        address[] memory next = new address[](participantKeys.length);
        for (uint256 i = 0; i < participantKeys.length; i++) {
            next[i] = vm.addr(participantKeys[i]);
        }
        (proofs, snapshots) = _makeSameForkSnapshot(MATH_CHANNEL, next, signerKeys);
        diamond.updateStateSnapshotSameFork(MATH_CHANNEL, proofs, snapshots, new MessageBlock[](0));
    }

    /// the evidence of `forkId`'s window: its commitments and their killed markers
    function _evidenceOf(bytes32 forkId) internal view returns (DisputeWindowEvidence memory) {
        bytes32[] memory forkIds = new bytes32[](1);
        forkIds[0] = forkId;
        return diamond.getDisputeWindows(MATH_CHANNEL, forkIds)[0].evidence;
    }

    /// `forkId`'s window still holds D's killed commitment, marked killed, and A's and B's surviving ones
    function _assertKilledMarkerKept(bytes32 forkId, string memory stage) internal view {
        DisputeWindowEvidence memory evidence = _evidenceOf(forkId);
        assertEq(evidence.disputeCommitments.length, 3, stage);
        assertTrue(evidence.isKilled[0], stage);
        assertFalse(evidence.isKilled[1], stage);
        assertFalse(evidence.isKilled[2], stage);
    }

    function _reducedForkOf(bytes32 forkId) internal view returns (bytes32 reducedForkId) {
        (reducedForkId,,) = diamond.getReducedResult(MATH_CHANNEL, forkId);
    }

    function _disputes(Dispute memory first) internal pure returns (Dispute[] memory disputes) {
        disputes = new Dispute[](1);
        disputes[0] = first;
    }

    function _disputes(Dispute memory first, Dispute memory second) internal pure returns (Dispute[] memory disputes) {
        disputes = new Dispute[](2);
        disputes[0] = first;
        disputes[1] = second;
    }

    function _disputes(Dispute memory first, Dispute memory second, Dispute memory third)
        internal
        pure
        returns (Dispute[] memory disputes)
    {
        disputes = new Dispute[](3);
        disputes[0] = first;
        disputes[1] = second;
        disputes[2] = third;
    }

    function _keys(uint256 first, uint256 second) internal pure returns (uint256[] memory keys) {
        keys = new uint256[](2);
        keys[0] = first;
        keys[1] = second;
    }

    function _keys(uint256 first, uint256 second, uint256 third) internal pure returns (uint256[] memory keys) {
        keys = new uint256[](3);
        keys[0] = first;
        keys[1] = second;
        keys[2] = third;
    }

    /// `participants` holds `pk`'s address
    function _holds(address[] memory participants, uint256 pk) internal pure returns (bool) {
        for (uint256 i = 0; i < participants.length; i++) {
            if (participants[i] == vm.addr(pk)) return true;
        }
        return false;
    }
}
