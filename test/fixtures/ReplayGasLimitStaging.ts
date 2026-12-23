// @spec-test-coverage-ignore: shared staging for the mapped fraud-proof replay gas-limit cases
import {
    ANCHORED_TAIL,
    appendInvalidTransition,
    prependStoredBlocks,
    stageAnchorBeforeUnfinalizedTail,
    uploadSelfRemovalDispute
} from "./ChallengeBoundaryStaging";
import type {
    RecordedDisputeSubmission,
    RecordedFraudProofApply,
    RecordedGasEstimate,
    RecordedReplayGasRead
} from "./customRpc/harnessControl/services/stub/StubService";
import { killAndDisputeStoredDispute } from "./EvidenceComparisonStaging";
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { killStoredDispute } from "./StoredDisputeKillStaging";
import type { ForkId } from "@/types/types";
import { Codec, Type, hash, sleep, tryDecodeCustomError } from "@/utils";
import { waitFor } from "@test/utils/waitFor";
import type { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { expect } from "chai";
import { isError } from "ethers";

/**
 * Estimate scale as a fraction of the chain's real estimate, without
 * headroom; with `times`, only the first `times` estimates are scaled.
 */
export type EstimateScale = {
    numerator: number;
    denominator: number;
    times?: number;
};

/** Run `dispute()` on a peer's host for the active fork. */
export async function disputeOnHost(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId = h.activeForkId!
): Promise<void> {
    await h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            await sm.disputeManager.dispute(args.forkId);
        },
        { forkId },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
}

/** A peer kills the dispute of its first stored dispute fraud proof, alone: its own dispute counts as accepted. */
export async function killStoredDisputeOnHost(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<void> {
    const { rejected } = await killStoredDispute(h, peerIndex, {
        isOwnDisputeAccepted: true
    });
    if (rejected) throw new Error(rejected);
}

/**
 * A settled fork whose peer 0 holds an invalid-transition fraud proof, so its
 * `dispute()` sends the fraud-proof multicall. The upload is recorded, not
 * sent (a real one derails the session); the chain's estimate for it is
 * answered scaled by `scale`. With `blockRead`, the dispute's latest-block
 * read answers `blockRead.gasLimit` as the block's gas limit.
 */
export async function disputeWithScaledEstimate(
    h: MathPeerTestHarness,
    scale: EstimateScale,
    options: { blockRead?: { gasLimit: bigint } } = {}
): Promise<{
    submissions: RecordedDisputeSubmission[];
    estimates: RecordedGasEstimate[];
    replayGas: bigint;
    stubbedBlockReads: number;
}> {
    await h.lifecycle.start(3, 3);
    const peer = h.getPeer(0);
    await h.byzantine.storeInvalidTransitionFraudProof(peer.index);
    const recorded = await h.rpcStub.recordDisputeSubmissions(peer.index);
    const estimates = await h.rpcStub.scaleReplayGasEstimates(peer.index, {
        methods: ["multicallIndependent"],
        ...scale
    });
    const stub = h.control(peer).stub;
    if (options.blockRead)
        await stub
            .stubReplayGasBlockRead(String(options.blockRead.gasLimit))
            .request();
    await disputeOnHost(h, peer.index);
    return {
        submissions: await recorded.submissions(),
        estimates: await estimates.estimates(),
        replayGas: await h.channelManager.getStateTransitionReplayGas(),
        stubbedBlockReads: await stub.getStubbedReplayGasBlockReads().request()
    };
}

/**
 * Peer 1 double-signs a block, so peers 0 and 2 each hold a BlockDoubleSign
 * proof against it and dispute on their own: a fraud-proof multicall whose
 * only proof replays nothing. Both peers' uploads are recorded, not sent, so
 * no dispute reaches the chain first. Peer 0's chain estimate for its
 * multicall is recorded unscaled, and its replay requirement and
 * latest-block reads are recorded.
 */
export async function disputeWithDoubleSignProof(
    h: MathPeerTestHarness
): Promise<{
    submissions: RecordedDisputeSubmission[];
    estimates: RecordedGasEstimate[];
    reads: RecordedReplayGasRead[];
    stubbedBlockReads: number;
}> {
    await h.lifecycle.start(3, 2);
    const peer = h.getPeer(0);
    const recorded = await h.rpcStub.recordDisputeSubmissions(peer.index);
    await h.rpcStub.recordDisputeSubmissions(2);
    const estimates = await h.rpcStub.scaleReplayGasEstimates(peer.index, {
        methods: ["multicallIndependent"],
        numerator: 1,
        denominator: 1
    });
    const reads = await h.rpcStub.recordReplayGasReads(peer.index);
    const stub = h.control(peer).stub;
    await stub.stubReplayGasBlockRead(null).request();
    await h.byzantine.submitDoubleSignBlock(1);
    await waitFor(
        async () => (await recorded.submissions()).length > 0,
        h.event.protocolEventTimeoutMs()
    );
    return {
        submissions: await recorded.submissions(),
        estimates: await estimates.estimates(),
        reads: await reads.reads(),
        stubbedBlockReads: await stub.getStubbedReplayGasBlockReads().request()
    };
}

/**
 * A committed spam dispute the killer holds a dispute fraud proof against,
 * whose check replays no transition; the killer's kill request sends the
 * real `applyDisputeFraudProofs`, with the chain's estimate for it answered
 * scaled by `scale`. `sends` counts the mined kill sends, resends included.
 * The kill's replay requirement and latest-block reads are recorded; with
 * `failReplayGasRead`, the first requirement read fails.
 */
export async function killWithScaledEstimate(
    h: MathPeerTestHarness,
    scale: EstimateScale,
    options: { failReplayGasRead?: boolean } = {}
): Promise<{
    storedProofTypes: number[];
    applies: RecordedFraudProofApply[];
    estimates: RecordedGasEstimate[];
    slashed: string[];
    spammer: string;
    sends: SendOutcomes;
    reads: RecordedReplayGasRead[];
    stubbedBlockReads: number;
}> {
    const { killer, spammer } = await h.scenario.stageUnkilledSpamDispute();
    const reads = await h.rpcStub.recordReplayGasReads(killer.index, {
        failFirst: options.failReplayGasRead ? 1 : 0
    });
    const stub = h.control(killer).stub;
    await stub.stubReplayGasBlockRead(null).request();
    const recorded = await h.rpcStub.recordDisputeFraudProofApplies(
        killer.index
    );
    const estimates = await h.rpcStub.scaleReplayGasEstimates(killer.index, {
        methods: ["applyDisputeFraudProofs"],
        ...scale
    });
    const before = await fraudProofSendOutcomes(h, killer.index);
    await killStoredDisputeOnHost(h, killer.index);
    const after = await fraudProofSendOutcomes(h, killer.index);
    return {
        storedProofTypes: await storedDisputeFraudProofTypes(h, killer.index),
        applies: await recorded.applies(),
        estimates: await estimates.estimates(),
        slashed: await h.query.onChainSlashedParticipants(),
        spammer: spammer.address,
        sends: sendDelta(
            before.applyDisputeFraudProofs,
            after.applyDisputeFraudProofs
        ),
        reads: await reads.reads(),
        stubbedBlockReads: await stub.getStubbedReplayGasBlockReads().request()
    };
}

/**
 * The killer of a committed spam dispute (see killWithScaledEstimate) has not
 * disputed yet, so its `dispute(forkId, { kill })` sends the kill and its own
 * dispute in one transaction of independent calls, forwarded to the chain and recorded.
 * The kill replays no transition; with `storeTransitionProof`, the killer
 * also holds an invalid-transition fraud proof (stored before the spam
 * dispute), which the multicall bundles and which replays. The chain's
 * estimate for the multicall is answered scaled by `scale`, and the replay
 * requirement reads are recorded; without `storeTransitionProof` the
 * latest-block reads are counted too.
 */
export async function killAndDisputeWithScaledEstimate(
    h: MathPeerTestHarness,
    scale: EstimateScale,
    options: { storeTransitionProof?: boolean } = {}
): Promise<{
    rejected: string;
    submissions: RecordedDisputeSubmission[];
    estimates: RecordedGasEstimate[];
    slashed: string[];
    spammer: string;
    reads: RecordedReplayGasRead[];
    stubbedBlockReads: number;
    replayGas: bigint;
}> {
    const killerIndex = 0;
    const { forkId, killer, spammer } =
        await h.scenario.stageUnkilledSpamDispute({
            killerIndex,
            // a fourth peer, so the transition proof's offender is neither
            // the spammer (the kill slashes it first) nor the next writer
            peerCount: options.storeTransitionProof ? 4 : undefined,
            beforeDispute: options.storeTransitionProof
                ? async () => {
                      const nextWriter = await h.query.getNextPeerToWrite();
                      const offender = [2, 3].find(
                          (index) =>
                              h.getPeer(index).address !== nextWriter.address
                      )!;
                      await h.byzantine.storeInvalidTransitionFraudProof(
                          killerIndex,
                          { offenderIndex: offender }
                      );
                  }
                : undefined
        });
    const recorded = await h.rpcStub.recordDisputeSubmissions(killer.index, {
        forward: true
    });
    const estimates = await h.rpcStub.scaleReplayGasEstimates(killer.index, {
        methods: ["multicallIndependent"],
        ...scale
    });
    const reads = await h.rpcStub.recordReplayGasReads(killer.index);
    const stub = h.control(killer).stub;
    if (!options.storeTransitionProof)
        await stub.stubReplayGasBlockRead(null).request();
    const { rejected } = await killAndDisputeStoredDispute(
        h,
        killer.index,
        spammer.address,
        forkId
    );
    return {
        rejected,
        submissions: await recorded.submissions(),
        estimates: await estimates.estimates(),
        slashed: await h.query.onChainSlashedParticipants(),
        spammer: spammer.address,
        reads: await reads.reads(),
        stubbedBlockReads: await stub.getStubbedReplayGasBlockReads().request(),
        replayGas: await h.channelManager.getStateTransitionReplayGas()
    };
}

/** Solidity proof types of the dispute fraud proofs a peer stored. */
async function storedDisputeFraudProofTypes(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<number[]> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm) =>
            sm.storage.disputeFraudProofs
                .getDisputeFraudProofs()
                .map((proof) => Number(proof.proofType)),
        {},
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
}

/** Mined outcomes of one manager function's sends, from a peer's gas usage. */
export type SendOutcomes = {
    succeeded: number;
    /** Gas the successful sends used. */
    succeededGasUsed: bigint;
    reverted: number;
    /** Gas the reverted sends burned. */
    revertedGasUsed: bigint;
};

/**
 * Mined outcomes of the fraud-proof sends a peer's chain signer broadcast,
 * resends included, per manager function.
 */
async function fraudProofSendOutcomes(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<
    Record<"applyDisputeFraudProofs" | "multicallIndependent", SendOutcomes>
> {
    const { gasUsage } = await h
        .control(h.getPeer(peerIndex))
        .query.getGasUsageTable()
        .request();
    const outcomes = (functionName: string): SendOutcomes => {
        const row = gasUsage.find((r) => r.functionName === functionName);
        return {
            succeeded: row?.successCount ?? 0,
            succeededGasUsed: BigInt(row?.successGasUsed ?? 0),
            reverted: row?.revertedCount ?? 0,
            revertedGasUsed: BigInt(row?.revertedGasUsed ?? 0)
        };
    };
    return {
        applyDisputeFraudProofs: outcomes("applyDisputeFraudProofs"),
        multicallIndependent: outcomes("multicallIndependent")
    };
}

/** The sends mined between two reads of a peer's send outcomes. */
function sendDelta(before: SendOutcomes, after: SendOutcomes): SendOutcomes {
    return {
        succeeded: after.succeeded - before.succeeded,
        succeededGasUsed: after.succeededGasUsed - before.succeededGasUsed,
        reverted: after.reverted - before.reverted,
        revertedGasUsed: after.revertedGasUsed - before.revertedGasUsed
    };
}

/** One mined kill send, alone or in a bundle: its gas limit and why it failed. */
export type MinedFraudProofSend = {
    gasLimit: bigint;
    /** Sent in a `multicallIndependent` bundle with another call. */
    isBundled: boolean;
    /**
     * Null when it landed; else the custom error of its replay as a call
     * with the same gas on the state it was mined on, "replayPassed" when
     * that replay does not fail, "outOfGas" when the send used its whole
     * limit and the replay ran out of gas too, or "undecoded" for another
     * revert without a custom error. A replay the node cannot run throws.
     */
    failure: string | null;
};

/** Why a replay failed; an error that is no execution failure is rethrown. */
function readReplayFailure(error: unknown, usedWholeLimit: boolean): string {
    const customError = tryDecodeCustomError(error);
    if (customError) return customError.name;
    // ethers makes every node answer to a call a CALL_EXCEPTION: the node's own message tells them apart
    const answer = isError(error, "CALL_EXCEPTION")
        ? String(error.info?.error?.message)
        : "";
    if (usedWholeLimit && /out of gas/i.test(answer)) return "outOfGas";
    if (/revert/i.test(answer)) return "undecoded";
    throw error;
}

/**
 * The kill sends of `sender` mined after `fromBlock`, sent alone
 * (`applyDisputeFraudProofs`) or in a bundle (`multicallIndependent`), resends
 * included, in mined order, read from the chain.
 */
export async function minedFraudProofSends(
    h: MathPeerTestHarness,
    sender: string,
    fromBlock: number
): Promise<MinedFraudProofSend[]> {
    const provider = h.provider;
    const manager = await h.channelManager.getAddress();
    const { interface: managerInterface } = h.channelManager;
    const killSelector = managerInterface.getFunction(
        "applyDisputeFraudProofs"
    ).selector;
    const readCalls = (data: string): string[] => {
        const call = managerInterface.parseTransaction({ data });
        return call?.name === "multicallIndependent"
            ? [...(call.args[0] as string[])]
            : [data];
    };
    const latest = await provider.getBlockNumber();
    const sends: MinedFraudProofSend[] = [];
    for (let number = fromBlock + 1; number <= latest; number++) {
        const block = await provider.getBlock(number, true);
        for (const tx of block!.prefetchedTransactions) {
            if (tx.from !== sender || tx.to !== manager) continue;
            const calls = readCalls(tx.data);
            if (!calls.some((call) => call.startsWith(killSelector))) continue;
            const isBundled = calls.length > 1;
            const receipt = (await provider.getTransactionReceipt(tx.hash))!;
            if (receipt.status === 1) {
                sends.push({ gasLimit: tx.gasLimit, isBundled, failure: null });
                continue;
            }
            let failure = "replayPassed";
            try {
                await provider.call({
                    from: tx.from,
                    to: tx.to,
                    data: tx.data,
                    gasLimit: tx.gasLimit,
                    blockTag: receipt.blockNumber - 1
                });
            } catch (error) {
                failure = readReplayFailure(
                    error,
                    receipt.gasUsed === tx.gasLimit
                );
            }
            sends.push({ gasLimit: tx.gasLimit, isBundled, failure });
        }
    }
    return sends;
}

/**
 * Whether `dispute` is a surviving commitment of its fork's on-chain window:
 * committed and not killed. A killed commitment stays in the window, marked
 * killed in its parallel `isKilled` flag. Read with one call, not
 * from logs: the provider answers an identical log query from its request
 * cache, so a query repeated right after the kill could miss its log.
 */
async function isDisputeCommittedOnChain(
    h: MathPeerTestHarness,
    dispute: DisputeStruct
): Promise<boolean> {
    const commitment = hash(Codec.encode(dispute, Type.Dispute));
    const [window] = await h.channelManager.getDisputeWindows(h.channelId, [
        dispute.input.forkId
    ]);
    const { disputeCommitments, isKilled } = window.evidence;
    return disputeCommitments.some(
        (committed, index) => committed === commitment && !isKilled[index]
    );
}

/**
 * A committed forced timeout dispute by peer 3 blaming the author of height 3,
 * who posted that block's calldata on-chain because peer 3 could not confirm
 * it. The killer (peer 0) refutes it with a TimeoutCalldataPosted dispute
 * fraud proof, whose check replays the posted block's transition on-chain.
 * Every peer's automatic kill is suppressed until the killer stored its proof,
 * then the killer's kill is restored so a test can drive it.
 * `beforeDispute` runs on the healthy fork, before the timeout dispute.
 */
export async function stageUnkilledTimeoutCalldataDispute(
    h: MathPeerTestHarness,
    options: {
        stateMachineGasLimit?: number;
        beforeDispute?: () => Promise<void>;
    } = {}
): Promise<{
    killerIndex: number;
    disputerIndex: number;
    dispute: DisputeStruct;
}> {
    const killerIndex = 0;
    const disputerIndex = 3;
    await h.lifecycle.timeoutSetup(4, 0, {
        timeConfig: { evidenceTime: 12 },
        stateMachineGasLimit: options.stateMachineGasLimit
    });
    // blocks 1 and 2 exist, so the posted block (3) gets no first-block grace
    await h.transition.advanceState({ count: 2 });
    const calldataAuthor = await h.query.getNextPeerToWrite();
    // peer 3 cannot confirm height 3, so its author posts it as calldata
    await h
        .control(h.getPeer(disputerIndex))
        .stub.stubRejectIngestedConfirmations()
        .request();
    await Promise.all(
        [0, 1, 2, 3].map((peerIndex) =>
            h.rpcStub.suppressTimeoutCheck(peerIndex)
        )
    );
    await h.network.blacklistAndDisconnectPeer(disputerIndex);
    await h.transition.advanceState({
        count: 1,
        waitForPeers: [0, 1, 2],
        waitForFinalization: false
    });
    await h.event.waitForPeers("onBlockCalldataPosted", [0, 1, 2, 3], 1, {
        mode: "atLeast"
    });
    await h.tamper.plantFreshTimeoutForParticipant(
        disputerIndex,
        calldataAuthor.address
    );
    await sleep(h.event.evidencePeriodWaitMs());
    h.contextApi.captureOriginalFork();
    h.event.resetEventSpies();
    await options.beforeDispute?.();

    const kills = await Promise.all(
        h.peers.map((peer) => h.rpcStub.suppressDisputeKill(peer.index))
    );
    // forced: the calldata is already on-chain, so an unforced timeout
    // upload would be refused by its race check
    const { dispute } = await h.tamper.postTamperedDispute(
        disputerIndex,
        (tampered) => {
            tampered.input.timeout.isForced = true;
        }
    );
    expect(Number(dispute.input.timeout.blockHeight)).to.equal(3);
    expect(dispute.input.timeout.participant).to.equal(calldataAuthor.address);
    // the skipped kill is the moment the killer stored its fraud proof
    await kills[killerIndex].waitUntilSkipped();
    await kills[killerIndex].restore();
    expect(
        await isDisputeCommittedOnChain(h, dispute),
        "the timeout dispute is committed before the kill"
    ).to.equal(true);
    return { killerIndex, disputerIndex, dispute };
}

/**
 * The killer's kill alone of the staged timeout dispute (see
 * stageUnkilledTimeoutCalldataDispute) sends the real
 * `applyDisputeFraudProofs`, with the chain's estimate for it answered scaled
 * by `scale`. The kill's latest-block read fails (`"fail"`), answers
 * `blockRead.gasLimit` as the block's gas limit, or answers the manager's
 * replay requirement (`"replayGas"`), a limit below what the replay needs.
 * With `passPreflight`, the handler's preflight of the mined revert at the
 * kill's limit is answered as passed once, so it resends.
 * `rejected` is the kill's rejection message, empty when it resolved.
 */
export async function killTimeoutCalldataRefutationWithScaledEstimate(
    h: MathPeerTestHarness,
    scale: EstimateScale,
    options: {
        blockRead?: { gasLimit: bigint } | "fail" | "replayGas";
        stateMachineGasLimit?: number;
        passPreflight?: boolean;
    } = {}
): Promise<{
    storedProofTypes: number[];
    applies: RecordedFraudProofApply[];
    estimates: RecordedGasEstimate[];
    replayGas: bigint;
    slashed: string[];
    disputer: string;
    committedAfterKill: boolean;
    stubbedBlockReads: number;
    rejected: string;
    sends: SendOutcomes;
    /** The kill's mined sends, read from the chain. */
    minedSends: MinedFraudProofSend[];
    passedPreflights: number;
}> {
    const { killerIndex, disputerIndex, dispute } =
        await stageUnkilledTimeoutCalldataDispute(h, {
            stateMachineGasLimit: options.stateMachineGasLimit
        });
    const storedProofTypes = await storedDisputeFraudProofTypes(h, killerIndex);
    const recorded =
        await h.rpcStub.recordDisputeFraudProofApplies(killerIndex);
    const estimates = await h.rpcStub.scaleReplayGasEstimates(killerIndex, {
        methods: ["applyDisputeFraudProofs"],
        ...scale
    });
    const killer = h.control(h.getPeer(killerIndex)).stub;
    const replayGas = await h.channelManager.getStateTransitionReplayGas();
    const { blockRead } = options;
    if (blockRead)
        await killer
            .stubReplayGasBlockRead(
                blockRead === "fail"
                    ? null
                    : String(
                          blockRead === "replayGas"
                              ? replayGas
                              : blockRead.gasLimit
                      )
            )
            .request();
    if (options.passPreflight) await killer.stubPassReplayPreflight().request();
    const before = await fraudProofSendOutcomes(h, killerIndex);
    const fromBlock = await h.provider.getBlockNumber();
    let rejected = "";
    try {
        await killStoredDisputeOnHost(h, killerIndex);
    } catch (error) {
        rejected = error instanceof Error ? error.message : String(error);
    }
    const after = await fraudProofSendOutcomes(h, killerIndex);
    return {
        storedProofTypes,
        applies: await recorded.applies(),
        estimates: await estimates.estimates(),
        replayGas,
        slashed: await h.query.onChainSlashedParticipants(),
        disputer: h.getPeer(disputerIndex).address,
        committedAfterKill: await isDisputeCommittedOnChain(h, dispute),
        stubbedBlockReads: await killer
            .getStubbedReplayGasBlockReads()
            .request(),
        rejected,
        sends: sendDelta(
            before.applyDisputeFraudProofs,
            after.applyDisputeFraudProofs
        ),
        minedSends: await minedFraudProofSends(
            h,
            h.getPeer(killerIndex).address,
            fromBlock
        ),
        passedPreflights: await killer.getPassedReplayPreflights().request()
    };
}

/**
 * The killer of the staged timeout dispute (see
 * stageUnkilledTimeoutCalldataDispute) has not disputed yet, so its
 * `dispute(forkId, { kill })` sends the replaying refutation and its own
 * dispute in one transaction of independent calls, forwarded to the chain and recorded,
 * with the chain's estimate for it answered scaled by `scale`. A kill sent
 * alone after a failed multicall is recorded too. With `blockRead:
 * "replayGas"`, the multicall's latest-block read (the first one) answers
 * the manager's replay requirement, a limit below what the replay needs.
 */
export async function killAndDisputeTimeoutCalldataRefutationWithScaledEstimate(
    h: MathPeerTestHarness,
    scale: EstimateScale,
    options: { stateMachineGasLimit?: number; blockRead?: "replayGas" } = {}
): Promise<{
    rejected: string;
    submissions: RecordedDisputeSubmission[];
    applies: RecordedFraudProofApply[];
    estimates: RecordedGasEstimate[];
    replayGas: bigint;
    slashed: string[];
    disputer: string;
    committedAfterKill: boolean;
    multicallSends: SendOutcomes;
    killSends: SendOutcomes;
}> {
    const { killerIndex, disputerIndex, dispute } =
        await stageUnkilledTimeoutCalldataDispute(h, {
            stateMachineGasLimit: options.stateMachineGasLimit
        });
    const recorded = await h.rpcStub.recordDisputeSubmissions(killerIndex, {
        forward: true
    });
    const applies = await h.rpcStub.recordDisputeFraudProofApplies(killerIndex);
    const estimates = await h.rpcStub.scaleReplayGasEstimates(killerIndex, {
        methods: ["multicallIndependent"],
        ...scale
    });
    const replayGas = await h.channelManager.getStateTransitionReplayGas();
    if (options.blockRead === "replayGas")
        await h
            .control(h.getPeer(killerIndex))
            .stub.stubReplayGasBlockRead(String(replayGas))
            .request();
    const disputer = h.getPeer(disputerIndex).address;
    const before = await fraudProofSendOutcomes(h, killerIndex);
    const { rejected } = await killAndDisputeStoredDispute(
        h,
        killerIndex,
        disputer,
        dispute.input.forkId
    );
    const after = await fraudProofSendOutcomes(h, killerIndex);
    return {
        rejected,
        submissions: await recorded.submissions(),
        applies: await applies.applies(),
        estimates: await estimates.estimates(),
        replayGas,
        slashed: await h.query.onChainSlashedParticipants(),
        disputer,
        committedAfterKill: await isDisputeCommittedOnChain(h, dispute),
        multicallSends: sendDelta(
            before.multicallIndependent,
            after.multicallIndependent
        ),
        killSends: sendDelta(
            before.applyDisputeFraudProofs,
            after.applyDisputeFraudProofs
        )
    };
}

/**
 * A committed self-removal dispute whose state proof ends in a block with an
 * invalid transition after the anchor (stageAnchorBeforeUnfinalizedTail).
 * Every auditor's automatic kill is suppressed until peer 0 stored its
 * DisputeInvalidBlockInStateProofApplyFraudProof, then peer 0's
 * kill alone sends the real `applyDisputeFraudProofs`, with the chain's
 * estimate for it answered scaled by `scale`.
 */
export async function killStateProofChallengeWithScaledEstimate(
    h: MathPeerTestHarness,
    scale: EstimateScale
): Promise<{
    storedProofTypes: number[];
    applies: RecordedFraudProofApply[];
    estimates: RecordedGasEstimate[];
    replayGas: bigint;
    slashed: string[];
    submitter: string;
}> {
    const killerIndex = 0;
    const { submitterIndex, offlineIndex } = ANCHORED_TAIL;
    await stageAnchorBeforeUnfinalizedTail(h);
    const kills = await Promise.all(
        [killerIndex, 1, offlineIndex].map((index) =>
            h.rpcStub.suppressDisputeKill(index)
        )
    );
    await uploadSelfRemovalDispute(
        h,
        submitterIndex,
        async (dispute) => {
            await prependStoredBlocks(h, dispute, [1, 2]);
            await appendInvalidTransition(h, dispute, submitterIndex);
        },
        { markMalicious: true }
    );
    // the skipped kill is the moment the killer stored its fraud proof
    await kills[0].waitUntilSkipped();
    await kills[0].restore();
    const recorded =
        await h.rpcStub.recordDisputeFraudProofApplies(killerIndex);
    const estimates = await h.rpcStub.scaleReplayGasEstimates(killerIndex, {
        methods: ["applyDisputeFraudProofs"],
        ...scale
    });
    await killStoredDisputeOnHost(h, killerIndex);
    return {
        storedProofTypes: await storedDisputeFraudProofTypes(h, killerIndex),
        applies: await recorded.applies(),
        estimates: await estimates.estimates(),
        replayGas: await h.channelManager.getStateTransitionReplayGas(),
        slashed: await h.query.onChainSlashedParticipants(),
        submitter: h.getPeer(submitterIndex).address
    };
}

/**
 * One peer sends both replaying fraud-proof transactions: its dispute (the
 * fraud-proof multicall, recorded instead of sent) and its kill of the staged
 * timeout dispute (sent for real, see stageUnkilledTimeoutCalldataDispute),
 * with every read of the manager's replay requirement recorded. The
 * transition fraud proof is stored on the healthy fork, before the timeout
 * dispute; the killer's dispute may already be sent by its own audit of the
 * timeout dispute, so the explicit `dispute()` below is a no-op then.
 */
export async function disputeThenKillRecordingReads(
    h: MathPeerTestHarness
): Promise<{
    reads: RecordedReplayGasRead[];
    submissions: RecordedDisputeSubmission[];
    applies: RecordedFraudProofApply[];
    replayGas: bigint;
}> {
    const killerIndex = 0;
    await stageUnkilledTimeoutCalldataDispute(h, {
        beforeDispute: async () => {
            await h.rpcStub.recordReplayGasReads(killerIndex);
            await h.rpcStub.recordDisputeSubmissions(killerIndex);
            const offender =
                await h.byzantine.storeInvalidTransitionFraudProof(killerIndex);
            // the killer slashes it once the dispute is accepted: its own
            // node must not dispute as a slashed signer
            await h.dispute.suppressDisputeInitiation([offender.index]);
        }
    });
    const killer = h.getPeer(killerIndex);
    const applies = await h.rpcStub.recordDisputeFraudProofApplies(
        killer.index
    );
    await disputeOnHost(h, killer.index);
    await killStoredDisputeOnHost(h, killer.index);
    const stub = h.control(killer).stub;
    return {
        reads: await stub.getRecordedReplayGasReads().request(),
        submissions: (await stub.getRecordedDisputeSubmissions().request())
            .submissions,
        applies: await applies.applies(),
        replayGas: await h.channelManager.getStateTransitionReplayGas()
    };
}
