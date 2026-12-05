// @spec-test-coverage-ignore: fraud-proof delivery staging exercised by explicit DisputeManager and E2E-SyncInstallDecision declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { timeoutWaitTime } from "@/types";
import type { Address } from "@/types/types";
import { Codec, Type } from "@/utils";
import type {
    DisputeSubmissionFailureSpec,
    RecordedDisputeSubmission
} from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import {
    commitmentOf,
    committedDisputeLogs
} from "@test/fixtures/DisputeWindowWorkflowStaging";
import { disputeOnHost } from "@test/fixtures/ReplayGasLimitStaging";
import { stageJoinerBypassServedBySync } from "@test/fixtures/SyncProofStaging";
import type { ConstructDisputeHold } from "@test/harness/actions/rpcStubActions";
import { resolveTestTimeConfig } from "@test/harness/core/testTimeConfig";
import type { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { expect } from "chai";
import { ZeroAddress } from "ethers";

/** The calldata bytes of peer 0's fraud proofs, alone and in one multicall with its upload. */
export type FraudProofDeliveryBytes = {
    proofsBytes: number;
    multicallBytes: number;
};

/**
 * Three peers; peer 0 stores an invalid-transition fraud proof against
 * another peer and its calldata bytes are measured
 * (`FraudProofDeliveryBytes`). Then peer 0's per-transaction calldata limit
 * is set to `limitOf(bytes)`, its uploads and its lone `applyFraudProofs`
 * are recorded (forwarded, or the lone send fails as `aloneFailure` says),
 * and peer 0 disputes the fork. Timeout checks are held, so the dispute
 * measured is the one sent. With `ownTimeout` peer 0's dispute also claims
 * the next writer's timeout, past its wait, so it has a reason of its own.
 * With `snapshotPostBeforeUpload` peers 1 and 2 do not dispute (the slash
 * would make them), the lone fraud proofs are held once they landed, peer 1
 * posts the latest final snapshot (prepared before the dispute), and then
 * the dispute goes on. Returns the recordings, the error
 * `dispute()` rejected with (or undefined) and the chain's slashes of the
 * offender.
 */
export async function disputeUnderFraudProofLimit(
    h: MathPeerTestHarness,
    options: {
        limitOf: (bytes: FraudProofDeliveryBytes) => number;
        aloneFailure?: DisputeSubmissionFailureSpec;
        ownTimeout?: boolean;
        snapshotPostBeforeUpload?: boolean;
    }
) {
    await h.lifecycle.start(3, 3);
    for (const peer of h.peers) {
        await h.rpcStub.suppressTimeoutCheck(peer.index);
        // the timeout's window expires while the test reads it
        if (options.ownTimeout) await h.rpcStub.holdReductionRace(peer.index);
    }
    const peer = h.getPeer(0);
    const forkId = h.activeForkId!;
    // their disputes would open a window and list the slash the post clears
    const quiet = options.snapshotPostBeforeUpload ? [1, 2] : [];
    await h.dispute.suppressDisputeInitiation(quiet);
    const snapshotPost = options.snapshotPostBeforeUpload
        ? await h
              .control(h.getPeer(1))
              .transition.prepareUpdateSnapshotSameFork(forkId)
              .request()
        : undefined;
    if (snapshotPost)
        expect(
            snapshotPost.canPost && snapshotPost.callData.length > 0,
            "premise: peer 1 has a newer final snapshot to post"
        ).to.equal(true);
    const offender = await h.byzantine.storeInvalidTransitionFraudProof(
        peer.index
    );
    if (options.ownTimeout) await plantTimelyNextWriterTimeout(h, peer.index);
    const bytes = await h
        .control(peer)
        .dispute.fraudProofDeliveryBytes(forkId)
        .request();
    const restoreLimit = await h.rpcStub.limitTransactionBytes(
        peer.index,
        options.limitOf(bytes)
    );
    const uploads = await h.rpcStub.recordDisputeSubmissions(peer.index, {
        forward: true
    });
    const lone = await h.rpcStub.recordFraudProofsAlone(peer.index, {
        failWith: options.aloneFailure,
        holdAt: snapshotPost ? "afterLanding" : undefined
    });

    const disputed = disputeOnHost(h, peer.index, forkId).then(
        () => undefined,
        (error: unknown) =>
            error instanceof Error ? error.message : String(error)
    );
    if (snapshotPost) {
        await lone.waitUntilHeld();
        const post = await h
            .getPeer(1)
            .p2pInstance.stateChannelManagerContract.multicall(
                snapshotPost.callData
            );
        await post.wait();
        await lone.release();
    }
    const failure = await disputed;
    await restoreLimit();
    await h.dispute.restoreDisputeInitiation(quiet);

    return {
        forkId,
        peer,
        offender,
        bytes,
        failure,
        uploads: await uploads.submissions(),
        lone: await lone.applies(),
        offenderSlashes: await readChainSlashes(h, offender.address)
    };
}

/**
 * Peer `disputerIndex` stores a timeout of the next writer, and the test waits
 * until that writer's wait after the head block has passed, so a dispute
 * that claims it is accepted on chain.
 */
async function plantTimelyNextWriterTimeout(
    h: MathPeerTestHarness,
    disputerIndex: number
): Promise<void> {
    const head = await h
        .control(h.getPeer(disputerIndex))
        .query.getLatestBlockInfo(h.activeForkId!)
        .request();
    const { header } = Codec.decode(head!.encodedBlock, Type.Block).transaction;
    const wait = timeoutWaitTime(
        resolveTestTimeConfig(),
        Number(header.transactionCnt) + 1
    );
    // planted first: the upload's window-created-too-early guard compares
    // against the timeout's minTimeStamp (set at plant time)
    await h.tamper.plantFreshTimeoutForNextWriter(disputerIndex);
    await h.event.waitUntilTimestamp(Number(header.timestamp) + wait + 2);
}

/** The chain's ChainSlashed logs of `participant`, in chain order. */
export async function readChainSlashes(
    h: MathPeerTestHarness,
    participant: Address
): Promise<{ transactionHash: string; blockNumber: number }[]> {
    const logs = await h.channelManager.queryFilter(
        h.channelManager.filters.ChainSlashed(h.channelId)
    );
    return logs
        .filter((log) => (log.args.participant as Address) === participant)
        .map((log) => ({
            transactionHash: log.transactionHash,
            blockNumber: log.blockNumber
        }));
}

/**
 * `upload` is `disputer`'s plain upload, mined and committed in a later
 * block than the one slash of each of `slashed` (the lone fraud proofs),
 * and its dispute lists exactly those slashes. Returns the uploaded dispute.
 */
export async function expectUploadAfterLoneProofs(
    h: MathPeerTestHarness,
    disputer: Address,
    slashed: Address[],
    upload: RecordedDisputeSubmission
): Promise<DisputeStruct> {
    expect(upload.method).to.equal("uploadDispute");
    expect(upload.fraudProofParticipants).to.deep.equal([]);
    expect(upload.revert).to.equal(null);
    const dispute = Codec.decode(upload.encodedDispute, Type.Dispute);
    expect(dispute.input.disputer).to.equal(disputer);
    expect(dispute.input.onChainSlashes).to.have.members(slashed);
    expect(dispute.input.onChainSlashes).to.have.length(slashed.length);
    const commit = (await committedDisputeLogs(h)).find(
        (log) => log.commitment === commitmentOf(dispute)
    );
    expect(commit, "the upload's commit log").to.not.equal(undefined);
    for (const participant of slashed) {
        const slashes = await readChainSlashes(h, participant);
        expect(slashes, `one slash of ${participant}`).to.have.length(1);
        expect(
            slashes[0].blockNumber,
            "the lone fraud proofs are mined before the upload"
        ).to.be.lessThan(commit!.blockNumber);
    }
    return dispute;
}

/**
 * `upload` is `disputer`'s plain upload with no slash. With the fraud proofs
 * left out it has no reason of its own, so it asks for an open dispute
 * window; there is none, and the chain refuses it before it is mined.
 */
export function expectReasonlessUploadRefused(
    upload: RecordedDisputeSubmission,
    disputer: Address
): void {
    expect(upload.method).to.equal("uploadDispute");
    expect(upload.fraudProofParticipants).to.deep.equal([]);
    const dispute = Codec.decode(upload.encodedDispute, Type.Dispute);
    expect(dispute.input.disputer).to.equal(disputer);
    expect([...dispute.input.onChainSlashes]).to.deep.equal([]);
    expect(dispute.input.requireExistingDisputeWindow).to.equal(true);
    expect(upload.revert?.name).to.equal("RaceConditionDisputeWindowNotOpen");
    expect(upload.waited, "the upload was not mined").to.equal(false);
}

/**
 * `upload` is `disputer`'s plain upload with the fraud proofs left out: it
 * lists no slash, claims a timeout, so it does not ask for an open window,
 * and it is mined and committed. Returns the uploaded dispute.
 */
export async function expectTimeoutUploadWithoutProofs(
    h: MathPeerTestHarness,
    upload: RecordedDisputeSubmission,
    disputer: Address
): Promise<DisputeStruct> {
    expect(upload.method).to.equal("uploadDispute");
    expect(upload.fraudProofParticipants).to.deep.equal([]);
    expect(upload.revert).to.equal(null);
    expect(upload.waited, "the upload was mined").to.equal(true);
    const dispute = Codec.decode(upload.encodedDispute, Type.Dispute);
    expect(dispute.input.disputer).to.equal(disputer);
    expect([...dispute.input.onChainSlashes]).to.deep.equal([]);
    expect(dispute.input.timeout.participant).to.not.equal(ZeroAddress);
    expect(dispute.input.requireExistingDisputeWindow).to.equal(false);
    const commit = (await committedDisputeLogs(h)).find(
        (log) => log.commitment === commitmentOf(dispute)
    );
    expect(commit, "the upload's commit log").to.not.equal(undefined);
    return dispute;
}

/**
 * Seated Charlie is served the colluders' bypass proof
 * (`stageJoinerBypassServedBySync`) while his upload's construction is held
 * at its state proof, after it read the stored proof of the two
 * conflicting final histories. His per-transaction calldata limit is then
 * set to that proof's `applyFraudProofs` alone, so it does not fit one
 * multicall with his upload; his lone `applyFraudProofs` and his uploads are
 * recorded and forwarded, the construction resumes and his dispute is
 * committed.
 */
export async function stageJoinerBypassProofsOverLimit(h: MathPeerTestHarness) {
    let hold: ConstructDisputeHold | undefined;
    const staged = await stageJoinerBypassServedBySync(h, {
        beforeSync: async (history) => {
            hold = await h.rpcStub.holdConstructDisputeAtStateProof(
                history.charlieIndex,
                history.forkId
            );
        }
    });
    const charlie = h.getPeer(staged.history.charlieIndex);
    const alice = h.getPeer(staged.history.aliceIndex);
    await hold!.waitUntilParked();
    const proofsBytes = await h
        .control(charlie)
        .dispute.storedFraudProofsAloneBytes(alice.address)
        .request();
    const restoreLimit = await h.rpcStub.limitTransactionBytes(
        charlie.index,
        proofsBytes
    );
    const lone = await h.rpcStub.recordFraudProofsAlone(charlie.index);
    const uploads = await h.rpcStub.recordDisputeSubmissions(charlie.index, {
        forward: true
    });
    await hold!.release();
    await h.assert.dispute.committedWait({
        peersIndices: [charlie.index],
        expectedCount: 1
    });
    await restoreLimit();
    return {
        ...staged,
        lone: await lone.applies(),
        uploads: await uploads.submissions()
    };
}
