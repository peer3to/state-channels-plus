// @spec-test-coverage-ignore: shared Foundry staging for encoded-dispute sizes on a deployed diamond, exercised by owning mapped test declarations
pragma solidity ^0.8.8;

import {BlockTransitionStaging} from "./BlockTransitionStaging.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// Disputes of an exact encoded size on the Math channel {A, B, C, D}: B's dispute holds block zero and A's block one
/// whose transaction body carries the padding (a large transaction). ABI encoding pads to 32-byte words, so a
/// canonical encoded dispute is a multiple of 32 bytes.
abstract contract DisputeSizeStaging is BlockTransitionStaging {
    PostedBlockBase internal sizeGenesisBase;

    function _stageSizeChannel() internal {
        sizeGenesisBase = _openMathChannel();
    }

    /// B's dispute whose canonical encoding is `encodedSize` bytes (a multiple of 32)
    function _disputeOfSize(uint256 encodedSize) internal view returns (Dispute memory dispute) {
        require(encodedSize % 32 == 0, "a canonical encoding is whole words");
        dispute = _paddedDispute(0);
        uint256 baseSize = abi.encode(dispute).length;
        require(encodedSize >= baseSize, "below the unpadded dispute");
        dispute = _paddedDispute(encodedSize - baseSize);
        assertEq(abi.encode(dispute).length, encodedSize, "premise: the staged encoded size");
    }

    /// B's unpadded dispute whose state proof has one milestone per entry of `milestoneBlocks`, each that many blocks:
    /// the dispute's block zero and block one, repeated. Upload admission reads the counts alone.
    function _disputeWithMilestones(uint256[] memory milestoneBlocks) internal view returns (Dispute memory dispute) {
        dispute = _paddedDispute(0);
        BlockConfirmation[] memory run = dispute.input.stateProof.milestones[0].blockConfirmations;
        MilestoneProof[] memory milestones = new MilestoneProof[](milestoneBlocks.length);
        for (uint256 i = 0; i < milestoneBlocks.length; i++) {
            milestones[i].blockConfirmations = new BlockConfirmation[](milestoneBlocks[i]);
            for (uint256 j = 0; j < milestoneBlocks[i]; j++) {
                milestones[i].blockConfirmations[j] = run[j % run.length];
            }
        }
        dispute.input.stateProof.milestones = milestones;
    }

    /// `dispute` signed by B, its encoding followed by `trailingBytes` zero bytes
    function _confirmationOf(Dispute memory dispute, uint256 trailingBytes)
        internal
        pure
        returns (DisputeConfirmation memory confirmation)
    {
        confirmation.signedDispute.encodedDispute = bytes.concat(abi.encode(dispute), new bytes(trailingBytes));
        confirmation.signedDispute.signature = _sign(B_KEY, confirmation.signedDispute.encodedDispute);
    }

    /// B's dispute whose block one carries `padding` bytes of transaction body
    function _paddedDispute(uint256 padding) private view returns (Dispute memory dispute) {
        Block memory one;
        one.transaction.header.channelId = MATH_CHANNEL;
        one.transaction.header.participant = vm.addr(A_KEY);
        one.transaction.header.forkId = sizeGenesisBase.latestStateSnapshot.forkId;
        one.transaction.header.transactionCnt = 1;
        one.transaction.header.timestamp = block.timestamp;
        one.transaction.body.data = new bytes(padding);
        one.previousBlockHash = sizeGenesisBase.previousBlockHash;
        one.inboundHeight = sizeGenesisBase.latestStateSnapshot.snapshotData.latestInboundMessageBlockHeight;
        ChannelBalance memory inboundHead = diamond.getChannelBalance(MATH_CHANNEL);
        dispute.input.channelId = MATH_CHANNEL;
        dispute.input.forkId = sizeGenesisBase.latestStateSnapshot.forkId;
        dispute.input.disputer = vm.addr(B_KEY);
        dispute.input.latestInboundMessageBlockHash = inboundHead.latestInboundMessageBlockHash;
        dispute.input.lastInboundMessageBlockHeight = inboundHead.latestInboundMessageBlockHeight;
        dispute.input.stateProof = _genesisRunTo(sizeGenesisBase, _signedBy(A_KEY, one));
        dispute.input.latestStateSnapshotHash = one.stateSnapshotHash;
        dispute.input.selfRemovals = new address[](1);
        dispute.input.selfRemovals[0] = dispute.input.disputer;
    }
}
