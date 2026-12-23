pragma solidity ^0.8.8;

import {DiamondHarness} from "../harness/DiamondHarness.sol";
import {StateChannelManagerInterface} from "../../../contracts/V1/StateChannelManagerInterface.sol";
import {DisputeFraudProofFacet} from "../../../contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol";
import {UtilityFacet} from "../../../contracts/V1/StateChannelDiamondProxy/UtilityFacet.sol";
import {
    ErrorNonCanonicalEncoding,
    RaceConditionDisputeEvidencePeriodExpired
} from "../../../contracts/V1/StateChannelDiamondProxy/Errors.sol";
import {TimeoutCalldataPosted, TimeoutTooEarly} from "../../../contracts/V1/types/DisputeFraudProofTypes.sol";
import "../../../contracts/V1/types/DataTypes.sol";

/// Exposes the facet's internal `_handleTimeoutTooEarly` so it can be driven directly -
/// the production body still runs, the harness only reaches it. `UtilityFacet` is
/// inherited because the handler resolves the dispute window's creation timestamp
/// through a self-call on the diamond's external surface, which a bare
/// `DisputeFraudProofFacet` deployment does not answer.
contract TimeoutTooEarlyPayloadHarness is DisputeFraudProofFacet, UtilityFacet {
    constructor() {
        // the harness already carries the utility facet's code, so the stateless
        // helpers `StateChannelCommon` calls externally resolve on itself
        utilityFacetAddress = address(this);
    }

    /// the disputer the handler kills and slashes, zero for the invalid verdict
    function handleTimeoutTooEarly(bytes memory encodedProof, Dispute memory dispute) external view returns (address) {
        (bool shouldKill, address[] memory slashed) = _handleTimeoutTooEarly(encodedProof, dispute);
        require(shouldKill == (slashed.length == 1) && slashed.length <= 1, "a kill slashes exactly its disputer");
        return shouldKill ? slashed[0] : address(0);
    }
}

// test naming: test_<targetFunction>_<property>
contract DisputeFraudProofFacetPayloadsTest is DiamondHarness {
    StateChannelManagerInterface internal diamond;

    uint256 internal constant ALICE_PK = 0xA11CE;
    uint256 internal constant BOB_PK = 0xB0B;
    uint256 internal constant TIMED_OUT_PK = 0xDEFA17;

    bytes32 internal constant EVIDENCE_CHANNEL_ID = keccak256("evidence-period-channel");
    bytes32 internal constant TIMEOUT_CHANNEL_ID = keccak256("timeout-too-early-channel");
    bytes32 internal constant CALLDATA_CHANNEL_ID = keccak256("timeout-calldata-channel");
    bytes32 internal constant TIMEOUT_FORK_ID = keccak256("timeout-too-early-fork");
    bytes32 internal constant CALLDATA_FORK_ID = keccak256("timeout-calldata-fork");

    address internal constant TIMED_OUT_PARTICIPANT = address(0x7157);

    uint256 internal constant POSTED_BLOCK_HEIGHT = 9;

    /// Absolute timestamps, so every expected operand is a test-owned value rather
    /// than a local copy of `block.timestamp` read back after a `vm.warp`.
    uint256 internal constant FIRST_UPLOAD_TIMESTAMP = 1_000;
    uint256 internal constant EVIDENCE_OVERSHOOT = 7;
    uint256 internal constant POSTED_BLOCK_TIMESTAMP = 2_100;
    uint256 internal constant POSTED_POST_TIMESTAMP = 2_300;

    function setUp() public {
        diamond = deployDiamond();
        _openChannel(EVIDENCE_CHANNEL_ID, _privateKeys());
    }

    // ---- uploadDispute: the evidence deadline of an already populated window ----

    // A second disputer arriving after the window's evidence period closed must be
    // told when that period ended and when it is now - two different values, so a
    // deadline computed from the wrong base or reported in the wrong slot fails.
    function test_uploadDispute_evidencePeriodExpired_revertsCarryingPeriodEndAndCurrentTimestamp() public {
        bytes32 forkId = diamond.getStateSnapshot(EVIDENCE_CHANNEL_ID).forkId;
        uint256 evidenceTime = diamond.getEvidenceTime();

        vm.warp(FIRST_UPLOAD_TIMESTAMP);
        DisputeConfirmation memory aliceConfirmation = _disputeConfirmation(EVIDENCE_CHANNEL_ID, forkId, ALICE_PK);
        vm.prank(vm.addr(ALICE_PK));
        diamond.uploadDispute(aliceConfirmation);

        // the window opened at the first upload, so its evidence period ends one
        // evidence time later; land strictly past it
        uint256 evidencePeriodEnd = FIRST_UPLOAD_TIMESTAMP + evidenceTime;
        uint256 lateTimestamp = evidencePeriodEnd + EVIDENCE_OVERSHOOT;
        vm.warp(lateTimestamp);

        DisputeConfirmation memory bobConfirmation = _disputeConfirmation(EVIDENCE_CHANNEL_ID, forkId, BOB_PK);
        vm.expectRevert(
            abi.encodeWithSelector(RaceConditionDisputeEvidencePeriodExpired.selector, evidencePeriodEnd, lateTimestamp)
        );
        vm.prank(vm.addr(BOB_PK));
        diamond.uploadDispute(bobConfirmation);
    }

    function test_uploadDispute_nonCanonicalEncodedDispute_revertsThroughDiamond() public {
        bytes32 forkId = diamond.getStateSnapshot(EVIDENCE_CHANNEL_ID).forkId;
        DisputeConfirmation memory confirmation = _disputeConfirmation(EVIDENCE_CHANNEL_ID, forkId, ALICE_PK);
        confirmation.signedDispute.encodedDispute =
            bytes.concat(confirmation.signedDispute.encodedDispute, abi.encode(uint256(0)));

        vm.prank(vm.addr(ALICE_PK));
        vm.expectRevert(abi.encodeWithSelector(ErrorNonCanonicalEncoding.selector));
        diamond.uploadDispute(confirmation);
        assertEq(diamond.getWindowCommitments(EVIDENCE_CHANNEL_ID, forkId).length, 0, "window was created");
    }

    // ---- _handleTimeoutTooEarly: an empty state proof ----

    // A proof is never empty (at the fork genesis it holds block zero, which carries the genesis
    // timestamp): an empty proof has no latest block to time the timeout from, so the allegation
    // is invalid instead of reading the genesis date from the chain.
    function test_handleTimeoutTooEarly_emptyStateProof_isInvalid() public {
        TimeoutTooEarlyPayloadHarness harness = new TimeoutTooEarlyPayloadHarness();

        Dispute memory dispute;
        dispute.input.channelId = TIMEOUT_CHANNEL_ID;
        dispute.input.forkId = TIMEOUT_FORK_ID;
        dispute.input.disputer = vm.addr(ALICE_PK);
        dispute.input.timeout.participant = TIMED_OUT_PARTICIPANT;
        dispute.input.timeout.blockHeight = 1;

        TimeoutTooEarly memory proof;
        assertEq(harness.handleTimeoutTooEarly(abi.encode(proof), dispute), address(0), "no verdict");
    }

    // ---- validateTimeoutCalldataPostedProof: an empty state proof ----

    // The second timeout-proof pipeline: the posted block's calldata is genuinely on chain, but
    // the state proof holds no block, so there is no latest block to time it from and the proof
    // is invalid.
    function test_validateTimeoutCalldataPostedProof_emptyStateProof_returnsFalse() public {
        SignedBlock memory postedBlock = _makeSignedBlock(
            TIMED_OUT_PK, CALLDATA_CHANNEL_ID, CALLDATA_FORK_ID, POSTED_BLOCK_HEIGHT, POSTED_BLOCK_TIMESTAMP, bytes32(0)
        );
        vm.warp(POSTED_POST_TIMESTAMP);
        vm.prank(vm.addr(TIMED_OUT_PK));
        diamond.postBlockCalldata(postedBlock, POSTED_POST_TIMESTAMP);

        TimeoutCalldataPosted memory proof;
        proof.postedBlock = postedBlock;
        proof.onChainTimestamp = POSTED_POST_TIMESTAMP;

        Dispute memory dispute;
        dispute.input.channelId = CALLDATA_CHANNEL_ID;
        dispute.input.forkId = CALLDATA_FORK_ID;
        dispute.input.timeout.participant = vm.addr(TIMED_OUT_PK);
        dispute.input.timeout.blockHeight = POSTED_BLOCK_HEIGHT;

        assertFalse(diamond.validateTimeoutCalldataPostedProof(proof, dispute));
    }

    /// A dispute the channel's own participant signs, with no timeout and no
    /// existing-window requirement, so admission turns only on the window state.
    function _disputeConfirmation(bytes32 channelId, bytes32 forkId, uint256 pk)
        internal
        view
        returns (DisputeConfirmation memory confirmation)
    {
        StateSnapshot memory snapshot = diamond.getStateSnapshot(channelId);
        Dispute memory dispute;
        dispute.input.channelId = channelId;
        dispute.input.forkId = forkId;
        dispute.input.disputer = vm.addr(pk);
        // anchored at the consumed inbound so the upload reaches the race checks
        dispute.input.latestInboundMessageBlockHash = snapshot.snapshotData.latestInboundMessageBlockHash;
        dispute.input.lastInboundMessageBlockHeight = snapshot.snapshotData.latestInboundMessageBlockHeight;

        confirmation.signedDispute.encodedDispute = abi.encode(dispute);
        confirmation.signedDispute.signature = _sign(pk, confirmation.signedDispute.encodedDispute);
        confirmation.signatures = new bytes[](0);
    }

    function _privateKeys() internal pure returns (uint256[] memory pks) {
        pks = new uint256[](2);
        pks[0] = ALICE_PK;
        pks[1] = BOB_PK;
    }
}
