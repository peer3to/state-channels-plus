// @spec-test-coverage-ignore: shared Foundry staging for reduction ranking and the timeout fold, exercised by owning mapped test declarations
pragma solidity ^0.8.8;

import {StateProofStaging} from "./StateProofStaging.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/DisputeTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// Linked histories for the reduction fold: chains of A-authored blocks whose progress pair `(inboundHeight, height)` is
/// chosen per block, branches that share a prefix and then diverge, and disputes whose last milestone is a slice of a
/// chain. Every block commits this fork's snapshot at its height and inbound height, so two branches differ from their
/// first own block on. The fold reads only the authenticated last run of each dispute (`_getCheckedLastRun`); the walk
/// and the audits that keep only valid disputes are covered by their own suites.
abstract contract ReductionStaging is StateProofStaging {
    /// branch salts: the shared trunk and two diverging branches
    bytes32 internal constant TRUNK = "trunk";
    bytes32 internal constant X = "branch x";
    bytes32 internal constant Y = "branch y";

    /// A linked run of blocks from `firstHeight`, one encoded block confirmation per height.
    struct History {
        uint256 firstHeight;
        BlockConfirmation[] blocks;
    }

    /// The inbound height of a chain's blocks: `low` below `raiseAt`, `high` from it on.
    struct InboundSteps {
        uint256 low;
        uint256 high;
        uint256 raiseAt;
    }

    // ---- inbound steps ----

    /// every block at inbound height `inbound`
    function _flat(uint256 inbound) internal pure returns (InboundSteps memory) {
        return InboundSteps(inbound, inbound, type(uint256).max);
    }

    /// blocks below `raiseAt` at `low`, from `raiseAt` on at `high` (a block consumed an inbound JOIN there)
    function _raised(uint256 low, uint256 high, uint256 raiseAt) internal pure returns (InboundSteps memory) {
        return InboundSteps(low, high, raiseAt);
    }

    // ---- chains ----

    /// blocks `firstHeight..lastHeight` of branch `salt`, the first linked to `previousHash`
    function _history(
        uint256 firstHeight,
        uint256 lastHeight,
        bytes32 previousHash,
        bytes32 salt,
        InboundSteps memory steps
    ) internal view returns (History memory chain) {
        chain.firstHeight = firstHeight;
        chain.blocks = new BlockConfirmation[](lastHeight - firstHeight + 1);
        _fill(chain, 0, previousHash, salt, steps);
    }

    /// the fork's history from block zero through `lastHeight` on branch `salt`
    function _genesisHistory(uint256 lastHeight, bytes32 salt, InboundSteps memory steps)
        internal
        view
        returns (History memory chain)
    {
        chain.firstHeight = 0;
        chain.blocks = new BlockConfirmation[](lastHeight + 1);
        chain.blocks[0] = _genesisBlockConfirmation();
        _fill(chain, 1, keccak256(chain.blocks[0].signedBlock.encodedBlock), salt, steps);
    }

    /// `base` up to the block before `forkHeight`, then branch `salt` from `forkHeight` through `lastHeight`, linked to
    /// that block
    function _branch(
        History memory base,
        uint256 forkHeight,
        uint256 lastHeight,
        bytes32 salt,
        InboundSteps memory steps
    ) internal view returns (History memory chain) {
        chain.firstHeight = base.firstHeight;
        chain.blocks = new BlockConfirmation[](lastHeight - base.firstHeight + 1);
        uint256 shared = forkHeight - base.firstHeight;
        for (uint256 i = 0; i < shared; i++) {
            chain.blocks[i] = base.blocks[i];
        }
        _fill(chain, shared, keccak256(base.blocks[shared - 1].signedBlock.encodedBlock), salt, steps);
    }

    /// the confirmation of `chain`'s block at `height`
    function _at(History memory chain, uint256 height) internal pure returns (BlockConfirmation memory) {
        return chain.blocks[height - chain.firstHeight];
    }

    /// the decoded block of `chain` at `height`
    function _blockAt(History memory chain, uint256 height) internal pure returns (Block memory) {
        return abi.decode(_at(chain, height).signedBlock.encodedBlock, (Block));
    }

    /// the hash of `chain`'s block at `height`, as the fold hashes it
    function _hashOf(History memory chain, uint256 height) internal pure returns (bytes32) {
        return keccak256(_at(chain, height).signedBlock.encodedBlock);
    }

    /// a milestone holding `chain`'s blocks `fromHeight..toHeight`
    function _slice(History memory chain, uint256 fromHeight, uint256 toHeight)
        internal
        pure
        returns (MilestoneProof memory milestone)
    {
        milestone.blockConfirmations = new BlockConfirmation[](toHeight - fromHeight + 1);
        for (uint256 i = 0; i < milestone.blockConfirmations.length; i++) {
            milestone.blockConfirmations[i] = _at(chain, fromHeight + i);
        }
    }

    /// `disputer`'s view whose last milestone is `chain`'s blocks `fromHeight..toHeight`
    function _view(address disputer, History memory chain, uint256 fromHeight, uint256 toHeight)
        internal
        view
        returns (Dispute memory)
    {
        return _disputeBy(disputer, _one(_slice(chain, fromHeight, toHeight)));
    }

    /// `_view` whose last milestone has `timedOut` time out at the height after its latest block
    function _timeoutView(
        address disputer,
        History memory chain,
        uint256 fromHeight,
        uint256 toHeight,
        address timedOut
    ) internal view returns (Dispute memory dispute) {
        dispute = _view(disputer, chain, fromHeight, toHeight);
        dispute.input.timeout.participant = timedOut;
        dispute.input.timeout.blockHeight = toHeight + 1;
    }

    // ---- the fold ----

    /// The block the fold selects for `disputes`, asserted the same for every input order (all orders up to three
    /// disputes).
    function _reducedBlock(Dispute[] memory disputes) internal view returns (Block memory selected) {
        ReduceOutput memory reduced = _reducedInEveryOrder(disputes);
        return reduced.latestBlock;
    }

    /// The timeout the fold selects for `disputes`, asserted the same for every input order.
    function _reducedTimeout(Dispute[] memory disputes) internal view returns (Timeout memory) {
        ReduceOutput memory reduced = _reducedInEveryOrder(disputes);
        return reduced.timeout;
    }

    /// The fold's result for `disputes`; its latest block and timeout are asserted the same for every input order.
    function _reducedInEveryOrder(Dispute[] memory disputes) internal view returns (ReduceOutput memory reduced) {
        require(disputes.length >= 1 && disputes.length <= 3, "one to three disputes");
        reduced = harness.reduce(disputes);
        bytes32 expected = keccak256(abi.encode(reduced.latestBlock, reduced.timeout));
        uint256 orderCount = disputes.length == 3 ? 6 : disputes.length;
        for (uint256 order = 1; order < orderCount; order++) {
            ReduceOutput memory other = harness.reduce(_permuted(disputes, order));
            assertEq(
                keccak256(abi.encode(other.latestBlock, other.timeout)), expected, "the input order does not matter"
            );
        }
    }

    /// `selected` is `chain`'s block at `height`
    function _assertSelected(Block memory selected, History memory chain, uint256 height, string memory message)
        internal
        pure
    {
        assertEq(selected.transaction.header.transactionCnt, height, message);
        assertEq(keccak256(abi.encode(selected)), _hashOf(chain, height), message);
    }

    function _single(Dispute memory first) internal pure returns (Dispute[] memory disputes) {
        disputes = new Dispute[](1);
        disputes[0] = first;
    }

    function _pair(Dispute memory first, Dispute memory second) internal pure returns (Dispute[] memory disputes) {
        disputes = new Dispute[](2);
        disputes[0] = first;
        disputes[1] = second;
    }

    function _triple(Dispute memory first, Dispute memory second, Dispute memory third)
        internal
        pure
        returns (Dispute[] memory disputes)
    {
        disputes = new Dispute[](3);
        disputes[0] = first;
        disputes[1] = second;
        disputes[2] = third;
    }

    // ---- timeouts ----

    /// A signed two blocks 7 after the shared block 6. `finalView`: final block 11 and its tail to 12, at inbound 1.
    /// `prunedBranch`: C's history up to the block 7 that consumes the JOIN (inbound 2), timing B out at 8
    function _prunedBranchTimeout() internal view returns (Dispute memory finalView, Dispute memory prunedBranch) {
        History memory trunk = _history(1, 6, keccak256("block 0"), TRUNK, _flat(1));
        finalView = _view(bob, _branch(trunk, 7, 12, X, _flat(1)), 11, 12);
        prunedBranch = _timeoutView(carol, _branch(trunk, 7, 7, Y, _flat(2)), 6, 7, bob);
    }

    /// blocks 40..51: inbound 9, block 51 consumes a JOIN (inbound 10)
    function _joinAtFiftyOne() internal view returns (History memory) {
        return _history(40, 51, keccak256("block 39"), TRUNK, _raised(9, 10, 51));
    }

    /// A's dispute ending at block 51 (inbound 10) that times out C at block 52; the chain anchor is this fork's
    /// snapshot at `anchorHeight` that consumed `anchorInbound` inbound blocks
    function _timeoutAgainstAnchor(uint256 anchorHeight, uint256 anchorInbound)
        internal
        returns (Dispute memory dispute)
    {
        harness.seedSnapshot(
            CHANNEL,
            _snapshotAt(
                anchorHeight, genesisData.participants, keccak256(abi.encode("inbound", anchorInbound)), anchorInbound
            )
        );
        dispute = _timeoutView(alice, _joinAtFiftyOne(), 50, 51, carol);
        _commit(dispute);
        _apply(
            dispute,
            DisputeFraudProofType.TimeoutSupersededByFinalState,
            _supersededProof(forkId, new MilestoneProof[](0), new StateSnapshot[](0))
        );
    }

    /// a final proof walked from the fork genesis: block zero and one, then a hop to block 20 that consumes C's JOIN
    /// (inbound 1), signed by A, B and C
    function _finalAtTwentyAfterCarolsJoin()
        internal
        returns (MilestoneProof[] memory milestones, StateSnapshot[] memory snapshots)
    {
        (, bytes32 joinHash) = _seedJoin(bytes32(0), 1, carol);
        StateSnapshot memory hop = _snapshotAt(20, _set(alice, bob, carol), joinHash, 1);
        milestones = _two(_genesisRun(2), _hopRun(hop, 1, _signers(ALICE_KEY, BOB_KEY, CAROL_KEY)));
        snapshots = _entries(genesis, hop);
        ProofWalkResult memory walk = _walk(milestones, snapshots);
        assertTrue(walk.valid, "premise: the final proof walks");
        assertEq(walk.finalizedSnapshot.blockHeight, 20, "premise: final block 20");
        assertEq(walk.finalizedSnapshot.snapshotData.latestInboundMessageBlockHeight, 1, "premise: at inbound 1");
    }

    // ---- private ----

    /// permutation `order` of up to three disputes (order 0 is the identity)
    function _permuted(Dispute[] memory disputes, uint256 order) private pure returns (Dispute[] memory permuted) {
        uint256 n = disputes.length;
        permuted = new Dispute[](n);
        if (n == 2) {
            permuted[0] = disputes[1];
            permuted[1] = disputes[0];
            return permuted;
        }
        uint256[3][6] memory orders = [
            [uint256(0), 1, 2],
            [uint256(0), 2, 1],
            [uint256(1), 0, 2],
            [uint256(1), 2, 0],
            [uint256(2), 0, 1],
            [uint256(2), 1, 0]
        ];
        for (uint256 i = 0; i < 3; i++) {
            permuted[i] = disputes[orders[order][i]];
        }
    }

    /// writes `chain.blocks[fromIndex..]`, the first linked to `previousHash`
    function _fill(
        History memory chain,
        uint256 fromIndex,
        bytes32 previousHash,
        bytes32 salt,
        InboundSteps memory steps
    ) private view {
        for (uint256 i = fromIndex; i < chain.blocks.length; i++) {
            uint256 height = chain.firstHeight + i;
            uint256 inbound = height >= steps.raiseAt ? steps.high : steps.low;
            Block memory b = _block(height, previousHash, _rankedSnapshotHash(height, inbound));
            b.inboundHeight = inbound;
            b.transaction.body.data = abi.encode(salt);
            bytes memory encoded = abi.encode(b);
            chain.blocks[i] = BlockConfirmation({
                signedBlock: SignedBlock({encodedBlock: encoded, signature: _sign(ALICE_KEY, encoded)}),
                signatures: new bytes[](0)
            });
            previousHash = keccak256(encoded);
        }
    }

    /// this fork's snapshot at `height` that consumed `inbound` inbound blocks
    function _rankedSnapshotHash(uint256 height, uint256 inbound) private view returns (bytes32) {
        return keccak256(
            abi.encode(
                _snapshotAt(height, genesisData.participants, keccak256(abi.encode("inbound", inbound)), inbound)
            )
        );
    }
}
