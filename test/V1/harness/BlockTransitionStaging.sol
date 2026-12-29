// @spec-test-coverage-ignore: shared Foundry staging for replayed Math blocks on a deployed diamond, exercised by owning mapped test declarations
pragma solidity ^0.8.8;

import {TimeoutCalldataPostedStaging} from "./TimeoutCalldataPostedStaging.sol";
import {StateChannelManagerInterface} from "../../../contracts/V1/StateChannelManagerInterface.sol";
import {MathState, MathStateMachine} from "../../../contracts/V1/examples/MathStateMachine/MathStateMachine.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/FraudProofTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// A deployed diamond with an open Math channel of A, B, C and D on its genesis fork, and blocks replayed on it the way
/// clients build them: each block commits the snapshot a funded replay of `add(1)` rebuilds, numbered by the block's
/// height, and carries that snapshot's inbound height.
abstract contract BlockTransitionStaging is TimeoutCalldataPostedStaging {
    uint256 internal constant A_KEY = 0xA11CE;
    uint256 internal constant B_KEY = 0xB0B;
    uint256 internal constant C_KEY = 0xC0FFEE;
    uint256 internal constant D_KEY = 0xDA7E;
    bytes32 internal constant MATH_CHANNEL = keccak256("block-transition-channel");

    StateChannelManagerInterface internal diamond;
    /// the Math channel's genesis base, set by `_stageHonestBlockOne`
    PostedBlockBase internal mathGenesis;
    /// A's honest block one on the genesis, encoded; set by `_stageHonestBlockOne`
    bytes internal honestBlockOne;

    /// deploys the diamond and opens A, B, C and D's channel; returns the base its block one builds on
    function _openMathChannel() internal returns (PostedBlockBase memory genesisBase) {
        diamond = deployDiamond();
        uint256[] memory pks = _mathKeys();
        _openChannel(MATH_CHANNEL, pks);
        MathState memory state;
        state.participants = new address[](pks.length);
        state.balances = new uint256[](pks.length);
        for (uint256 i = 0; i < pks.length; i++) {
            state.participants[i] = vm.addr(pks[i]);
        }
        StateSnapshot memory genesis = diamond.getStateSnapshot(MATH_CHANNEL);
        assertEq(genesis.snapshotData.stateMachineStateHash, keccak256(abi.encode(state)), "staged genesis state");
        genesisBase = _genesisBase(MATH_CHANNEL, genesis, abi.encode(state));
    }

    /// `add(1)` by `pk` on `base` at `height`, committing the snapshot the replay rebuilds and its inbound height;
    /// returns the base the next block builds on
    function _replayedBlock(uint256 pk, PostedBlockBase memory base, uint256 height)
        internal
        returns (Block memory honestBlock, PostedBlockBase memory nextBase)
    {
        honestBlock.transaction.header.channelId = MATH_CHANNEL;
        honestBlock.transaction.header.forkId = base.latestStateSnapshot.forkId;
        honestBlock.transaction.header.participant = vm.addr(pk);
        honestBlock.transaction.header.transactionCnt = height;
        honestBlock.transaction.header.timestamp = block.timestamp;
        honestBlock.transaction.body.data = abi.encodeCall(MathStateMachine.add, (1));
        honestBlock.previousBlockHash = base.previousBlockHash;
        (StateSnapshot memory next, bytes memory nextState) = _fundedReplay(diamond, MATH_CHANNEL, base, honestBlock);
        honestBlock.stateSnapshotHash = keccak256(abi.encode(next));
        honestBlock.inboundHeight = next.snapshotData.latestInboundMessageBlockHeight;
        nextBase = PostedBlockBase(next, nextState, keccak256(abi.encode(honestBlock)));
    }

    /// opens the Math channel and replays A's honest block one on its genesis
    function _stageHonestBlockOne() internal {
        mathGenesis = _openMathChannel();
        (Block memory blockOne,) = _replayedBlock(A_KEY, mathGenesis, 1);
        honestBlockOne = abi.encode(blockOne);
    }

    /// block one with A's honest transition and snapshot; with `isInflated` it claims one inbound block more than
    /// that snapshot consumed
    function _blockOne(bool isInflated) internal view returns (SignedBlock memory) {
        Block memory b = abi.decode(honestBlockOne, (Block));
        if (isInflated) b.inboundHeight += 1;
        return _signedBy(A_KEY, b);
    }

    /// the Math channel's block zero, encoded
    function _blockZero() internal view returns (bytes memory) {
        return _encodedGenesisBlock(MATH_CHANNEL, mathGenesis.latestStateSnapshot);
    }

    /// A, B, C and D's keys
    function _mathKeys() internal pure returns (uint256[] memory pks) {
        pks = new uint256[](4);
        pks[0] = A_KEY;
        pks[1] = B_KEY;
        pks[2] = C_KEY;
        pks[3] = D_KEY;
    }

    function _signedBy(uint256 pk, Block memory b) internal pure returns (SignedBlock memory) {
        bytes memory encoded = abi.encode(b);
        return SignedBlock({encodedBlock: encoded, signature: _sign(pk, encoded)});
    }

    /// the invalid-transition proof of `invalidBlock` replayed on `base`, whose block is `encodedPreviousBlock`
    function _invalidTransitionProof(
        SignedBlock memory invalidBlock,
        bytes memory encodedPreviousBlock,
        PostedBlockBase memory base
    ) internal pure returns (FraudProof memory) {
        BlockInvalidStateTransitionProof memory proof;
        proof.invalidBlock = invalidBlock;
        proof.previousBlock.encodedBlock = encodedPreviousBlock;
        proof.previousBlockStateSnapshot = base.latestStateSnapshot;
        proof.previousStateStateMachineState = base.encodedLatestState;
        return FraudProof({
            proofType: FraudProofType.BlockInvalidStateTransition,
            slashes: _toSet(abi.decode(invalidBlock.encodedBlock, (Block)).transaction.header.participant),
            encodedProof: abi.encode(proof)
        });
    }

    /// `submitter` applies `fraudProof` on the Math channel
    function _applyFraudProofAs(address submitter, FraudProof memory fraudProof) internal {
        FraudProof[] memory proofs = new FraudProof[](1);
        proofs[0] = fraudProof;
        vm.prank(submitter);
        diamond.applyFraudProofs(proofs, FraudProofVerificationContext({channelId: MATH_CHANNEL}));
    }

    /// `disputerPk`'s dispute on the Math channel's genesis fork carrying `stateProof`, without a timeout, signed and
    /// uploaded at the chain's inbound head
    function _uploadMathDispute(uint256 disputerPk, StateProof memory stateProof)
        internal
        returns (Dispute memory dispute)
    {
        dispute.input.stateProof = stateProof;
        return _uploadAs(disputerPk, dispute);
    }

    /// `dispute` by `disputerPk` on the Math channel's current fork at the chain's inbound head, its latest state the
    /// one its proof's latest block commits; signed and uploaded
    function _uploadAs(uint256 disputerPk, Dispute memory dispute) internal returns (Dispute memory) {
        return _uploadAs(disputerPk, dispute, new uint256[](0));
    }

    /// `_uploadAs` with the confirmation also signed by `coSignerKeys`: threshold-final when the disputer and the
    /// co-signers cover the on-chain threshold set
    function _uploadAs(uint256 disputerPk, Dispute memory dispute, uint256[] memory coSignerKeys)
        internal
        returns (Dispute memory)
    {
        dispute = _filledMathDispute(disputerPk, dispute);
        DisputeConfirmation memory confirmation = _confirmed(disputerPk, dispute, coSignerKeys);
        vm.prank(dispute.input.disputer);
        diamond.uploadDispute(confirmation);
        return dispute;
    }

    /// `dispute` signed by its disputer and by `coSignerKeys`
    function _confirmed(uint256 disputerPk, Dispute memory dispute, uint256[] memory coSignerKeys)
        internal
        pure
        returns (DisputeConfirmation memory confirmation)
    {
        confirmation.signedDispute.encodedDispute = abi.encode(dispute);
        confirmation.signedDispute.signature = _sign(disputerPk, confirmation.signedDispute.encodedDispute);
        confirmation.signatures = new bytes[](coSignerKeys.length);
        for (uint256 i = 0; i < coSignerKeys.length; i++) {
            confirmation.signatures[i] = _sign(coSignerKeys[i], confirmation.signedDispute.encodedDispute);
        }
    }

    /// `disputerPk`'s upload of `dispute`, filled in as by `_uploadAs`, reverts with `refusal`
    function _expectUploadRefusal(uint256 disputerPk, Dispute memory dispute, bytes memory refusal) internal {
        dispute = _filledMathDispute(disputerPk, dispute);
        DisputeConfirmation memory confirmation = _confirmed(disputerPk, dispute, new uint256[](0));
        vm.expectRevert(refusal);
        vm.prank(vm.addr(disputerPk));
        diamond.uploadDispute(confirmation);
    }

    /// `dispute` by `disputerPk` on the Math channel's current fork at the chain's inbound head, its latest state the
    /// one its proof's latest block commits; not uploaded
    function _filledMathDispute(uint256 disputerPk, Dispute memory dispute) internal view returns (Dispute memory) {
        ChannelBalance memory inboundHead = diamond.getChannelBalance(MATH_CHANNEL);
        dispute.input.channelId = MATH_CHANNEL;
        dispute.input.forkId = diamond.getStateSnapshot(MATH_CHANNEL).forkId;
        dispute.input.disputer = vm.addr(disputerPk);
        dispute.input.latestInboundMessageBlockHash = inboundHead.latestInboundMessageBlockHash;
        dispute.input.lastInboundMessageBlockHeight = inboundHead.latestInboundMessageBlockHeight;
        (, Block memory latestBlock) = _latestBlockOf(dispute.input.stateProof);
        dispute.input.latestStateSnapshotHash = latestBlock.stateSnapshotHash;
        return dispute;
    }

    /// the genesis run of the Math channel: its block zero, then `blockOne`
    function _genesisRunTo(PostedBlockBase memory genesisBase, SignedBlock memory blockOne)
        internal
        pure
        returns (StateProof memory stateProof)
    {
        stateProof = _genesisProof(MATH_CHANNEL, genesisBase.latestStateSnapshot);
        BlockConfirmation[] memory run = new BlockConfirmation[](2);
        run[0] = stateProof.milestones[0].blockConfirmations[0];
        run[1].signedBlock = blockOne;
        stateProof.milestones[0].blockConfirmations = run;
    }

    function _latestBlockOf(StateProof memory stateProof) private pure returns (bool, Block memory) {
        BlockConfirmation[] memory run = stateProof.milestones[stateProof.milestones.length - 1].blockConfirmations;
        return (true, abi.decode(run[run.length - 1].signedBlock.encodedBlock, (Block)));
    }

    function _isSlashedOnMathChannel(uint256 pk) internal view returns (bool) {
        return diamond.isParticipantSlashedOnChain(MATH_CHANNEL, vm.addr(pk));
    }
}
