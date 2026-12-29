// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.8;

import {BlockTransitionStaging} from "../harness/BlockTransitionStaging.sol";
import {TimeoutCalldataPosted, TimeoutTooEarly} from "../../../contracts/V1/types/DisputeFraudProofTypes.sol";
import {
    RaceConditionBlockCalldataTimestampTooLate,
    RaceConditionDisputeTimeoutNotMinTimestamp,
    RaceConditionDisputeTimeoutPreviousBlockProducerPostedCalldataMismatch,
    RaceConditionDisputeTimeoutWindowCreatedTooEarly
} from "../../../contracts/V1/StateChannelDiamondProxy/Errors.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/DisputeTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// A signs block one at `signedAt`; C times out B at block two with an upload one second after the deadline that runs
/// from A's signed timestamp. A posts block one `POST_DELAY` later, or not at all; B posts block two one
/// second after the upload, before the deadline that runs from A's early post. D submits the two timeout proofs.
/// Both proofs must give the same answer: whether A's post extends B's time.
contract TimeoutDeadlineTest is BlockTransitionStaging {
    uint256 internal constant POST_DELAY = 15;

    enum Post {
        None,
        BeforeUpload
    }

    struct Scenario {
        Post post;
        bool isForced;
        /// the timeout carries B's signature on block one
        bool isPredecessorSigned;
        /// the named producer of block one; A when zero and `isProducerOmitted` is false
        address producer;
        bool isProducerOmitted;
        /// the claimed posting status of the named producer
        bool isPostClaimed;
    }

    PostedBlockBase internal oneBase;
    SignedBlock internal one;
    /// what A posts at block one's slot: block one, unless a test replaces it
    SignedBlock internal postedOne;
    uint256 internal postedOneAt;
    uint256 internal signedAt;
    uint256 internal window;

    function setUp() public {
        vm.warp(1_000_000);
        PostedBlockBase memory genesisBase = _openMathChannel();
        mathGenesis = genesisBase;
        signedAt = block.timestamp;
        (Block memory blockOne, PostedBlockBase memory base) = _replayedBlock(A_KEY, genesisBase, 1);
        oneBase = base;
        one = _signedBy(A_KEY, blockOne);
        postedOne = one;
        window = diamond.getP2pTime() + diamond.getAgreementTime() + diamond.getChainFallbackTime();
        assertGt(window, POST_DELAY, "premise: A posts inside its own window");
    }

    // ---- the post of block one before the upload ----

    function test_aPostBeforeTheUploadExtendsTheTimeOfAnUnsignedWriter() public {
        _assertExtended(_scenario(Post.BeforeUpload));
    }

    function test_aPostBeforeAForcedUploadExtendsTheTimeOfAnUnsignedWriter() public {
        Scenario memory s = _scenario(Post.BeforeUpload);
        s.isForced = true;
        _assertExtended(s);
    }

    // B held block one before A posted it: block two after the signed deadline is late in both proofs
    function test_aPostBeforeTheUploadGivesNoTimeToAWriterThatSignedThePredecessor() public {
        Scenario memory s = _scenario(Post.BeforeUpload);
        s.isPredecessorSigned = true;
        _assertNotExtended(s);
    }

    function test_aPostBeforeAForcedUploadGivesNoTimeToAWriterThatSignedThePredecessor() public {
        Scenario memory s = _scenario(Post.BeforeUpload);
        s.isPredecessorSigned = true;
        s.isForced = true;
        _assertNotExtended(s);
    }

    function test_withoutAPostTheTimeRunsFromTheSignedTimestamp() public {
        _assertNotExtended(_scenario(Post.None));
    }

    // ---- a producer the upload did not verify for block one ----

    function test_anOmittedProducerGetsNoBenefitFromItsUnverifiedStatus() public {
        Scenario memory s = _scenario(Post.BeforeUpload);
        s.isProducerOmitted = true;
        s.isPostClaimed = false;
        _assertExtended(s);
    }

    function test_aMisnamedProducerGetsNoBenefitFromItsUnverifiedStatus() public {
        Scenario memory s = _scenario(Post.BeforeUpload);
        s.producer = vm.addr(D_KEY);
        s.isPostClaimed = false;
        _assertExtended(s);
    }

    function test_aMisnamedProducerInAForcedTimeoutGetsNoBenefitFromItsUnverifiedStatus() public {
        Scenario memory s = _scenario(Post.BeforeUpload);
        s.producer = vm.addr(D_KEY);
        s.isPostClaimed = false;
        s.isForced = true;
        _assertExtended(s);
    }

    // ---- the upload checks the named producer's status ----

    function test_aForcedUploadThatDeniesThePredecessorsPostIsRefused() public {
        Scenario memory s = _scenario(Post.BeforeUpload);
        s.isForced = true;
        s.isPostClaimed = false;
        _expectStatusMismatch(s, true);
    }

    function test_aForcedUploadThatClaimsAMissingPostIsRefused() public {
        Scenario memory s = _scenario(Post.None);
        s.isForced = true;
        s.isPostClaimed = true;
        _expectStatusMismatch(s, false);
    }

    // ---- the time checks of the upload, the same for a forced timeout ----

    function test_aForcedUploadOverTheWritersPostIsAcceptedFromItsMinimumTimestamp() public {
        Scenario memory s = _scenario(Post.None);
        s.isForced = true;
        _postBlockTwo();
        Dispute memory dispute = _timeoutDispute(s);
        dispute.input.timeout.minTimeStamp = signedAt + window + 1;

        // one second early, and the deadline's own second: the writer's time
        for (uint256 early = 2; early > 0; early--) {
            vm.warp(signedAt + window + 1 - early);
            _expectUploadRefusal(
                dispute,
                abi.encodeWithSelector(
                    RaceConditionDisputeTimeoutNotMinTimestamp.selector, signedAt + window + 1, block.timestamp
                )
            );
        }

        vm.warp(signedAt + window + 1);
        dispute = _uploadAs(C_KEY, dispute);
        assertTrue(_isDisputeSurviving(diamond, dispute), "the forced timeout is admitted");
    }

    // the honest minimum timestamp: the second after the deadline
    function test_aPlainUploadWithTheHonestMinimumIsRefusedInTheDeadlinesSecondAndValidInTheNext() public {
        Dispute memory dispute = _timeoutDispute(_scenario(Post.None));
        dispute.input.timeout.minTimeStamp = signedAt + window + 1;
        vm.warp(signedAt + window);
        _expectUploadRefusal(
            dispute,
            abi.encodeWithSelector(
                RaceConditionDisputeTimeoutNotMinTimestamp.selector, signedAt + window + 1, block.timestamp
            )
        );

        vm.warp(signedAt + window + 1);
        dispute = _uploadAs(C_KEY, dispute);
        TimeoutTooEarly memory early;
        _assertVerdict(dispute, DisputeFraudProofType.TimeoutTooEarly, abi.encode(early), false);
    }

    function test_aForcedUploadIntoAWindowOpenedAtTheDeadlineIsRefused() public {
        Dispute memory opening;
        opening.input.stateProof = _genesisRunTo(mathGenesis, one);
        vm.warp(signedAt + window);
        _uploadAs(D_KEY, opening);

        Scenario memory s = _scenario(Post.None);
        s.isForced = true;
        _postBlockTwo();
        Dispute memory dispute = _timeoutDispute(s);
        dispute.input.timeout.minTimeStamp = signedAt + window + 1;
        vm.warp(signedAt + window + 1);
        _expectUploadRefusal(
            dispute,
            abi.encodeWithSelector(
                RaceConditionDisputeTimeoutWindowCreatedTooEarly.selector, signedAt + window, signedAt + window + 1
            )
        );
    }

    // ---- what is posted at block one's slot ----

    // the chain does not check a posted signature: the posted bytes of block one count whatever signature they carry
    function test_aPostOfThePredecessorWithOtherSignatureBytesExtendsTheTime() public {
        postedOne.signature = hex"1234";
        _assertExtended(_scenario(Post.BeforeUpload));
    }

    function test_aPostOfAnotherBlockAtThePredecessorsSlotExtendsNothing() public {
        Block memory other = abi.decode(one.encodedBlock, (Block));
        other.transaction.header.timestamp += 1;
        postedOne = _signedBy(A_KEY, other);
        _assertNotExtended(_scenario(Post.BeforeUpload));
    }

    // a proof that leaves the post out is judged from the signed timestamp: no revert, and no kill
    function test_aProofThatLeavesTheCountedPostOutIsJudgedFromTheSignedTimestamp() public {
        (Dispute memory dispute, TimeoutCalldataPosted memory posted) = _stage(_scenario(Post.BeforeUpload));
        posted.previousBlockOnChainTimestamp = 0;
        delete posted.previousBlockcalldata;
        TimeoutTooEarly memory early;

        assertFalse(diamond.validateTimeoutCalldataPostedProof(posted, dispute));
        _assertVerdict(dispute, DisputeFraudProofType.TimeoutTooEarly, abi.encode(early), false);
    }

    // a post earlier than the block's signed timestamp does not shorten the writer's time
    function test_aPostBeforeTheSignedTimestampLeavesTheSignedDeadline() public {
        postedOneAt = signedAt - 1;
        vm.warp(postedOneAt);
        vm.prank(vm.addr(A_KEY));
        diamond.postBlockCalldata(postedOne);

        vm.warp(signedAt + window);
        Dispute memory dispute = _uploadAs(C_KEY, _timeoutDispute(_scenario(Post.BeforeUpload)));
        _assertVerdict(
            dispute, DisputeFraudProofType.TimeoutTooEarly, abi.encode(TimeoutTooEarly(postedOneAt, postedOne)), true
        );
    }

    // ---- a signature that does not give up the extra time ----

    function test_anotherParticipantsSignatureOnThePredecessorDoesNotForfeitTheTime() public {
        _assertSignatureDoesNotForfeit(_sign(D_KEY, one.encodedBlock));
    }

    function test_theWritersSignatureOnAnotherBlockDoesNotForfeitTheTime() public {
        _assertSignatureDoesNotForfeit(_sign(B_KEY, "another block"));
    }

    function _assertSignatureDoesNotForfeit(bytes memory signature) internal {
        Scenario memory s = _scenario(Post.BeforeUpload);
        _postBlockOne(signedAt + POST_DELAY);
        vm.warp(signedAt + window + 1);
        Dispute memory dispute = _timeoutDispute(s);
        dispute.input.timeout.participantSignatureOnPreviousBlock = signature;
        dispute = _uploadAs(C_KEY, dispute);
        _assertVerdict(
            dispute, DisputeFraudProofType.TimeoutTooEarly, abi.encode(TimeoutTooEarly(postedOneAt, postedOne)), true
        );
    }

    // ---- both edges of the extended deadline ----

    function test_anUploadAtTheExtendedDeadlineIsTooEarlyAndTheSecondAfterIsNot() public {
        Scenario memory s = _scenario(Post.BeforeUpload);
        _postBlockOne(signedAt + POST_DELAY);
        TimeoutTooEarly memory early = TimeoutTooEarly(postedOneAt, postedOne);
        uint256 beforeUpload = vm.snapshotState();

        vm.warp(postedOneAt + window);
        Dispute memory dispute = _uploadAs(C_KEY, _timeoutDispute(s));
        _assertVerdict(dispute, DisputeFraudProofType.TimeoutTooEarly, abi.encode(early), true);

        vm.revertToState(beforeUpload);
        vm.warp(postedOneAt + window + 1);
        dispute = _uploadAs(C_KEY, _timeoutDispute(s));
        _assertVerdict(dispute, DisputeFraudProofType.TimeoutTooEarly, abi.encode(early), false);
    }

    // A never writes block one: its time runs from block zero and holds the evidence time on top
    function test_aTimeoutAfterBlockZeroIsTooEarlyAtTheDeadlineWithTheFirstBlockGraceAndValidInTheNext() public {
        uint256 deadline = mathGenesis.latestStateSnapshot.timestamp + diamond.getEvidenceTime() + window;
        Dispute memory timedOut;
        timedOut.input.stateProof = _genesisProof(MATH_CHANNEL, mathGenesis.latestStateSnapshot);
        timedOut.input.timeout.participant = vm.addr(A_KEY);
        timedOut.input.timeout.blockHeight = 1;
        TimeoutTooEarly memory early;
        uint256 beforeUpload = vm.snapshotState();

        vm.warp(deadline);
        Dispute memory dispute = _uploadAs(C_KEY, timedOut);
        _assertVerdict(dispute, DisputeFraudProofType.TimeoutTooEarly, abi.encode(early), true);

        vm.revertToState(beforeUpload);
        vm.warp(deadline + 1);
        dispute = _uploadAs(C_KEY, timedOut);
        _assertVerdict(dispute, DisputeFraudProofType.TimeoutTooEarly, abi.encode(early), false);
    }

    function test_aPostAtTheExtendedDeadlineIsInTimeAndTheSecondAfterIsLate() public {
        _postBlockOne(signedAt + POST_DELAY);
        vm.warp(postedOneAt + window);
        Dispute memory dispute = _uploadAs(C_KEY, _timeoutDispute(_scenario(Post.BeforeUpload)));
        uint256 afterUpload = vm.snapshotState();

        for (uint256 late = 0; late < 2; late++) {
            vm.warp(postedOneAt + window + late);
            TimeoutCalldataPosted memory proof;
            proof.postedBlock = _postBlockTwo();
            proof.onChainTimestamp = block.timestamp;
            proof.latestStateSnapshot = oneBase.latestStateSnapshot;
            proof.latestStateStateMachineState = oneBase.encodedLatestState;
            proof.previousBlockOnChainTimestamp = postedOneAt;
            proof.previousBlockcalldata = postedOne;
            _assertVerdict(dispute, DisputeFraudProofType.TimeoutCalldataPosted, abi.encode(proof), late == 0);
            vm.revertToState(afterUpload);
        }
    }

    // ---- the posting window ----

    // block one's author has until its timestamp + agreementTime + chainFallbackTime, that second included
    function test_blockOneIsPostedInTheLastSecondOfItsWindowAndRefusedOneSecondLater() public {
        _assertPostingWindow(A_KEY, one);
    }

    function test_aLaterBlockIsPostedInTheLastSecondOfItsWindowAndRefusedOneSecondLater() public {
        (Block memory blockTwo,) = _replayedBlock(B_KEY, oneBase, 2);
        _assertPostingWindow(B_KEY, _signedBy(B_KEY, blockTwo));
    }

    // an invalid timestamp near the maximum overflows the limit, which is then no limit
    function test_aBlockWhosePostingLimitOverflowsIsPosted() public {
        Block memory other = abi.decode(one.encodedBlock, (Block));
        other.transaction.header.timestamp = type(uint256).max;
        SignedBlock memory posted = _signedBy(A_KEY, other);
        vm.prank(vm.addr(A_KEY));
        diamond.postBlockCalldata(posted);
        (bool isFound,) =
            diamond.getBlockCallDataCommitment(MATH_CHANNEL, oneBase.latestStateSnapshot.forkId, 1, vm.addr(A_KEY));
        assertTrue(isFound, "the slot holds the post");
    }

    // after the writer's deadline its predecessor cannot be posted any more, so the deadline is fixed; another block at
    // the predecessor's slot is accepted by its later timestamp, and the timeout, which states no post, stands
    function test_afterTheWritersDeadlineNoPostOfThePredecessorRefutesTheTimeout() public {
        vm.warp(signedAt + window + 1);
        Dispute memory dispute = _uploadAs(C_KEY, _timeoutDispute(_scenario(Post.None)));
        vm.expectPartialRevert(RaceConditionBlockCalldataTimestampTooLate.selector);
        vm.prank(vm.addr(A_KEY));
        diamond.postBlockCalldata(one);

        Block memory other = abi.decode(one.encodedBlock, (Block));
        other.transaction.header.timestamp = block.timestamp;
        postedOne = _signedBy(A_KEY, other);
        _postBlockOne(block.timestamp);
        _assertVerdict(
            dispute, DisputeFraudProofType.TimeoutTooEarly, abi.encode(TimeoutTooEarly(postedOneAt, postedOne)), false
        );
    }

    // ---- a window opened at the writer's chain point ----

    // the paused writer B opens the window chainFallbackTime before its deadline
    function test_aWindowOpenedAtTheWritersChainPointRefusesAnHonestTimeoutAndKillsAFalseMinimum() public {
        vm.warp(signedAt + window - diamond.getChainFallbackTime());
        Dispute memory paused;
        paused.input.stateProof = _genesisRunTo(mathGenesis, one);
        paused.input.selfRemovals = _toSet(vm.addr(B_KEY));
        _uploadAs(B_KEY, paused);

        vm.warp(signedAt + window + 1);
        Dispute memory timedOut = _timeoutDispute(_scenario(Post.None));
        timedOut.input.timeout.minTimeStamp = signedAt + window + 1;
        _expectUploadRefusal(
            C_KEY,
            timedOut,
            abi.encodeWithSelector(
                RaceConditionDisputeTimeoutWindowCreatedTooEarly.selector,
                signedAt + window - diamond.getChainFallbackTime(),
                signedAt + window + 1
            )
        );
        vm.warp(signedAt + window - 1);
        timedOut.input.timeout.minTimeStamp = 0;
        timedOut = _uploadAs(C_KEY, timedOut);
        TimeoutTooEarly memory early;
        _assertVerdict(timedOut, DisputeFraudProofType.TimeoutTooEarly, abi.encode(early), true);
    }

    // ---- staging ----

    /// an honest status for A as the named producer
    function _scenario(Post post) internal pure returns (Scenario memory s) {
        s.post = post;
        s.isPostClaimed = post == Post.BeforeUpload;
    }

    /// A's post extends B's time: the timeout is too early, and B's post is in time
    function _assertExtended(Scenario memory s) internal {
        _assertBothProofs(s, true);
    }

    /// B's time ended at the signed deadline: neither proof touches the timeout or slashes C
    function _assertNotExtended(Scenario memory s) internal {
        _assertBothProofs(s, false);
    }

    function _assertBothProofs(Scenario memory s, bool isExtended) internal {
        (Dispute memory dispute, TimeoutCalldataPosted memory posted) = _stage(s);
        assertEq(diamond.validateTimeoutCalldataPostedProof(posted, dispute), isExtended, "the view's verdict");
        _assertVerdict(dispute, DisputeFraudProofType.TimeoutCalldataPosted, abi.encode(posted), isExtended);
        _assertVerdict(
            dispute,
            DisputeFraudProofType.TimeoutTooEarly,
            abi.encode(TimeoutTooEarly(posted.previousBlockOnChainTimestamp, posted.previousBlockcalldata)),
            isExtended
        );
    }

    /// D submits the proof; every change is rolled back
    function _assertVerdict(
        Dispute memory dispute,
        DisputeFraudProofType proofType,
        bytes memory encodedProof,
        bool shouldKill
    ) internal {
        uint256 state = vm.snapshotState();
        DisputeFraudProof[] memory proofs = new DisputeFraudProof[](1);
        proofs[0] = DisputeFraudProof({
            proofType: proofType, slashes: _toSet(vm.addr(C_KEY)), dispute: dispute, encodedProof: encodedProof
        });
        vm.prank(vm.addr(D_KEY));
        diamond.applyDisputeFraudProofs(proofs);

        assertEq(_isDisputeSurviving(diamond, dispute), !shouldKill, "the timeout dispute survives unless killed");
        assertEq(_isSlashedOnMathChannel(C_KEY), shouldKill, "the disputer is slashed only with the kill");
        assertEq(_isSlashedOnMathChannel(D_KEY), !shouldKill, "an unsupported proof costs its sender");
        vm.revertToState(state);
    }

    /// the uploaded timeout and the proof of B's post, showing A's post when there is one
    function _stage(Scenario memory s) internal returns (Dispute memory dispute, TimeoutCalldataPosted memory proof) {
        if (s.post == Post.BeforeUpload) _postBlockOne(signedAt + POST_DELAY);
        vm.warp(signedAt + window + 1);
        dispute = _uploadAs(C_KEY, _timeoutDispute(s));
        vm.warp(block.timestamp + 1);
        proof.postedBlock = _postBlockTwo();
        proof.onChainTimestamp = block.timestamp;
        proof.latestStateSnapshot = oneBase.latestStateSnapshot;
        proof.latestStateStateMachineState = oneBase.encodedLatestState;
        if (s.post != Post.None) {
            proof.previousBlockOnChainTimestamp = postedOneAt;
            proof.previousBlockcalldata = postedOne;
        }
    }

    function _timeoutDispute(Scenario memory s) internal view returns (Dispute memory dispute) {
        dispute.input.stateProof = _genesisRunTo(mathGenesis, one);
        Timeout memory timeout = dispute.input.timeout;
        timeout.participant = vm.addr(B_KEY);
        timeout.blockHeight = 2;
        timeout.isForced = s.isForced;
        if (!s.isProducerOmitted) {
            timeout.previousBlockProducer = s.producer == address(0) ? vm.addr(A_KEY) : s.producer;
        }
        timeout.previousBlockProducerPostedCalldata = s.isPostClaimed;
        if (s.isPredecessorSigned) timeout.participantSignatureOnPreviousBlock = _sign(B_KEY, one.encodedBlock);
    }

    /// `posted` is accepted in the last second of its author's window and refused one second later
    function _assertPostingWindow(uint256 authorPk, SignedBlock memory posted) internal {
        Block memory postedBlock = abi.decode(posted.encodedBlock, (Block));
        uint256 last =
            postedBlock.transaction.header.timestamp + diamond.getAgreementTime() + diamond.getChainFallbackTime();
        vm.warp(last + 1);
        vm.expectRevert(abi.encodeWithSelector(RaceConditionBlockCalldataTimestampTooLate.selector, last, last + 1));
        vm.prank(vm.addr(authorPk));
        diamond.postBlockCalldata(posted);

        vm.warp(last);
        vm.prank(vm.addr(authorPk));
        diamond.postBlockCalldata(posted);
    }

    function _postBlockOne(uint256 at) internal {
        vm.warp(at);
        vm.prank(vm.addr(A_KEY));
        diamond.postBlockCalldata(postedOne);
        postedOneAt = at;
    }

    function _postBlockTwo() internal returns (SignedBlock memory two) {
        (Block memory blockTwo,) = _replayedBlock(B_KEY, oneBase, 2);
        two = _signedBy(B_KEY, blockTwo);
        vm.prank(vm.addr(B_KEY));
        diamond.postBlockCalldata(two);
    }

    function _expectStatusMismatch(Scenario memory s, bool isPosted) internal {
        if (s.post == Post.BeforeUpload) _postBlockOne(signedAt + POST_DELAY);
        vm.warp(signedAt + window + 1);
        _expectUploadRefusal(
            _timeoutDispute(s),
            abi.encodeWithSelector(
                RaceConditionDisputeTimeoutPreviousBlockProducerPostedCalldataMismatch.selector,
                vm.addr(A_KEY),
                1,
                s.isPostClaimed,
                isPosted
            )
        );
    }

    /// C's upload of `dispute` reverts with `refusal`
    function _expectUploadRefusal(Dispute memory dispute, bytes memory refusal) internal {
        _expectUploadRefusal(C_KEY, dispute, refusal);
    }
}
