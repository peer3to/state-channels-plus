import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { SourceEligibility } from "@/stateManager/membership/MembershipService";
import { BlockOrigin } from "@/storage/QueueStorage";
import { Status } from "@/types";
import { BlockConfirmationEthersType } from "@/types/ethers";
import { FraudProofType, toSolidityFraudProofType } from "@/types/sol-enums";
import type { Address, Hash } from "@/types/types";
import { Codec, sleep, Type } from "@/utils";
import * as factory from "@test/factory";
import { CHAIN_READ_FAILED_MESSAGE } from "@test/fixtures/customRpc/harnessControl/services/chainReads/ChainReadsService";
import { INJECTED_MEMBERSHIP_INTERNAL_FAILURE } from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import {
    ingestAbsentSenderBlockOnFrozenFork,
    ingestAcrossFreezeAfterDisputeCheck
} from "@test/fixtures/DisputeFreezeStaging";
import { probeSyncingQueuedSource } from "@test/fixtures/MilestoneSyncStaging";
import {
    restoreDequeuedEntry,
    QUEUED_HEIGHT,
    stagePrunedObserver,
    withQueuedBlockMadePast
} from "@test/fixtures/PastBlockStaging";
import { assertDeployedMaximum } from "@test/fixtures/QueueDeploymentFixture";
import {
    assertStoredTipCopyDrainsNextBlock,
    probeJunkSourceAcrossUnreducedWindow
} from "@test/fixtures/QueueDrainStaging";
import {
    failQueueDrainCheck,
    failQueueTimeoutCheck,
    INJECTED_QUEUE_CHECK_FAILURE,
    INJECTED_MERGE_FAILURE,
    MALFORMED_CONFIRMATIONS,
    QueueIntakeFixture,
    runExecutorWithFailingConfirmation
} from "@test/fixtures/QueueIntakeFixture";
import {
    assertOutsiderProofDoesNotAdmitCopy,
    assertSyncingAbsentSenderBlacklisted,
    stageAbsentGossipAcrossUnreducedWindow
} from "@test/fixtures/QueueNetworkRetentionFixture";
import {
    freezeDuringProbe,
    probeOverlappingExpiries,
    probeSilentSource,
    probeTwoQueuedSources,
    probeWithThrowingSync
} from "@test/fixtures/QueueProbeOwnerStaging";
import {
    admitJoinedSender,
    deliverBlockDuringOwnDispute,
    runQueueAfterFreeze,
    stageFrozenQueue,
    stageQueueAtBound
} from "@test/fixtures/QueueWaitingBlockStaging";
import {
    QUEUE_TIMEOUT,
    queueThroughFreeze,
    queueThroughReduction,
    queueTimeoutBeforeOpening
} from "@test/fixtures/QueueWaitStaging";
import {
    runAuthorCheckWithFailingChainRead,
    runExecutorWithFailingValidationRead,
    runWrongGenesisWithFailingChainRead
} from "@test/fixtures/ValidationReadFailureStaging";
import { MathTestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { id } from "ethers";

// a copy committed on chain carries onChainTimestamp, so the queue judges it
// with the calldata strategy: the participant strategy plus the chain-only
// deviations. Both tests read that routing off its two observable effects.

describe("Unit: BlockQueueManager", () => {
    it("a queue timeout firing after the runtime aborted sends its source no probe", async () => {
        const f = new QueueIntakeFixture();
        await f.start();
        const supplier = f.h.control(f.h.getPeer(1));
        await supplier.stub.stubCountSpectateRequests().request();
        // the abort cuts the runtime and parks before its timers are cancelled
        const releaseDisposal = await f.h.rpcStub.holdRuntimeDisposal(0);
        try {
            const syncCalls = await f.h.execOnHost(
                f.h.getPeer(0),
                async (sm, args, { ethers }) => {
                    const spectate = sm.p2pManager.localRpc.spectateService;
                    const sync = spectate.requestSync;
                    let calls = 0;
                    spectate.requestSync = (...parameters) => {
                        calls++;
                        return sync.apply(spectate, parameters);
                    };
                    const schedule = sm.timeoutManager.scheduleTask.bind(
                        sm.timeoutManager
                    );
                    let fired!: () => void;
                    const timeoutFired = new Promise<void>((resolve) => {
                        fired = resolve;
                    });
                    sm.timeoutManager.scheduleTask = (task, delay, name) =>
                        schedule(
                            name?.startsWith("BlockQueueManager.queueTimeout -")
                                ? async () => {
                                      await task();
                                      fired();
                                  }
                                : task,
                            delay,
                            name
                        );
                    try {
                        const block = ethers.AbiCoder.defaultAbiCoder().decode(
                            [args.blockType],
                            args.encodedBlockConfirmation
                        )[0];
                        await sm.blockQueueManager.ingestBlockConfirmation(
                            block,
                            { origin: args.origin, senderAddress: args.source }
                        );
                        sm.abort();
                        await timeoutFired;
                        return calls;
                    } finally {
                        spectate.requestSync = sync;
                        sm.timeoutManager.scheduleTask = schedule;
                    }
                },
                {
                    blockType: BlockConfirmationEthersType,
                    encodedBlockConfirmation: f.encodedBlockConfirmation,
                    origin: BlockOrigin.NETWORK as const,
                    source: f.h.getPeer(1).address
                }
            );
            // premise: the timeout probed its source in the aborted runtime
            expect(syncCalls).to.equal(1);
            await sleep(1_000);
            expect(
                await supplier.stub.getSpectateRequestCount().request()
            ).to.equal(0);
        } finally {
            await releaseDisposal();
        }
    });

    it("a block on the current fork frozen as disputed, from a sender absent from the membership view → the sender must prove it first, as on an undisputed fork: one sync, and with no proof it is not queued, with no blacklist", async function () {
        const f = new QueueIntakeFixture();
        await f.start();
        expect(await ingestAbsentSenderBlockOnFrozenFork(f)).to.deep.equal({
            eligibility: String(SourceEligibility.ABSENT),
            syncCalls: 1,
            keepConnection: true,
            isQueued: false,
            isForkStopped: true
        });
        expect(
            await f.control.query.isBlacklisted(f.strangers[0]).request()
        ).to.equal(false);
    });

    it("a participant's block whose fork is frozen as disputed between its sender admission and the intake's queue write → queued: the freeze keeps the fork's queue for the unfreeze", async function () {
        const f = new QueueIntakeFixture();
        await f.start();
        expect(await ingestAcrossFreezeAfterDisputeCheck(f)).to.deep.equal({
            isFirstCheckDisputed: false,
            keepConnection: true,
            isQueued: true,
            isForkStopped: true
        });
    });

    it("an internal failure of the queue timeout's disputed-fork check, no failed chain read → fatal through the runtime's error funnel; the entry is not put back and its source gets no verdict", async () => {
        const f = new QueueIntakeFixture();
        await f.start();
        await failQueueTimeoutCheck(f, "internal");
        await MathTestSession.settleDetached({
            expectedErrorIncludes: INJECTED_QUEUE_CHECK_FAILURE
        });
        expect(
            await f.control.query.isBlockQueued(f.block.hash).request()
        ).to.equal(false);
        expect(
            await f.control.query
                .isBlacklisted(f.h.getPeer(1).address)
                .request()
        ).to.equal(false);
    });

    it("a queue timeout's disputed-fork chain read that no RPC provider answers → fatal through the runtime's error funnel; the entry is not put back for a recheck and its source gets no verdict", async () => {
        const f = new QueueIntakeFixture();
        await f.start();
        const observation = await failQueueTimeoutCheck(f, "chainRead");
        await MathTestSession.settleDetached({
            expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
        });
        expect(observation!.chain.failureCodes).to.deep.equal(["ECONNREFUSED"]);
        expect(
            await f.control.query.isBlockQueued(f.block.hash).request()
        ).to.equal(false);
        expect(
            await f.control.query
                .isBlacklisted(f.h.getPeer(1).address)
                .request()
        ).to.equal(false);
    });

    it("a queue drain's disputed-fork chain read that no RPC provider answers → fatal through the runtime's error funnel; the dequeued block is not put back and its source gets no verdict", async () => {
        const f = new QueueIntakeFixture();
        await f.start();
        const { hash, observation } = await failQueueDrainCheck(f, "transport");
        await MathTestSession.settleDetached({
            expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
        });
        expect(observation.chain.reads).to.equal(1);
        expect(observation.chain.failureCodes).to.deep.equal(["ECONNREFUSED"]);
        expect(await f.control.query.isBlockQueued(hash).request()).to.equal(
            false
        );
        expect(
            await f.control.query
                .isBlacklisted(f.h.getPeer(1).address)
                .request()
        ).to.equal(false);
    });

    it("a queue drain's disputed-fork read that reverts, an internal failure → fatal through the runtime's error funnel; the dequeued block is not put back and its source gets no verdict", async () => {
        const f = new QueueIntakeFixture();
        await f.start();
        const { hash, observation } = await failQueueDrainCheck(f, "revert");
        await MathTestSession.settleDetached({
            expectedErrorIncludes: "CALL_EXCEPTION"
        });
        expect(await f.control.query.isBlockQueued(hash).request()).to.equal(
            false
        );
        expect(observation.chain.reads).to.equal(1);
        expect(observation.chain.failureCodes).to.deep.equal([
            "CALL_EXCEPTION"
        ]);
        expect(
            await f.control.query
                .isBlacklisted(f.h.getPeer(1).address)
                .request()
        ).to.equal(false);
    });

    it("a disputed-fork check that passes in the queue drain and gets no answer from any RPC provider in the block's validation → fatal through the runtime's error funnel; the dequeued block is not put back and no further drain follows", async () => {
        const r = await runExecutorWithFailingConfirmation("chain");
        await MathTestSession.settleDetached({
            expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
        });
        // premise: the drain's check passed, and the validation's check failed
        expect(r.checks).to.equal(2);
        expect(r.dequeued).to.equal(true);
        expect(r.threw).to.equal(true);
        expect(r.queuedAfter).to.equal(false);
        // no queue timeout and no further drain follows the failure
        expect(
            r.scheduledAfter.filter((name) =>
                name.startsWith("BlockQueueManager.")
            )
        ).to.deep.equal([]);
    });

    it("the merge of a stored block's copy that throws an internal error → fatal through the runtime's error funnel; its source gets no verdict", async () => {
        const f = new QueueIntakeFixture();
        await f.start({ transitionCount: 1 });
        await f.receiveStoredCopyWithFailingMerge();
        await MathTestSession.settleDetached({
            expectedErrorIncludes: INJECTED_MERGE_FAILURE
        });
        expect(
            await f.control.query
                .isBlacklisted(f.h.getPeer(1).address)
                .request()
        ).to.equal(false);
    });

    it("a block confirmation that fails with an error that is no chain read → fatal through the runtime's error funnel; the dequeued block is not put back and no further drain follows", async () => {
        const r = await runExecutorWithFailingConfirmation("other");
        await MathTestSession.settleDetached({
            expectedErrorIncludes: "not a chain read"
        });
        expect(r.dequeued).to.equal(true);
        expect(r.threw).to.equal(true);
        expect(r.queuedAfter).to.equal(false);
        // no queue timeout and no further drain follows the failure
        expect(
            r.scheduledAfter.filter((name) =>
                name.startsWith("BlockQueueManager.")
            )
        ).to.deep.equal([]);
    });

    it("a commitment read of the block's validation that no RPC provider answers → fatal through the runtime's error funnel; the dequeued block is not put back and not applied", async () => {
        const r = await runExecutorWithFailingValidationRead(
            "getBlockCallDataCommitment",
            "transport"
        );
        await MathTestSession.settleDetached({
            expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
        });
        // one read failed at the transport and none was asked again
        expect(r.observation.chain.failureCodes).to.deep.equal([
            "ECONNREFUSED"
        ]);
        expect(r.observation.chain.reads).to.equal(1);
        expect(r.dequeued).to.equal(true);
        expect(r.afterFailure.threw).to.equal(true);
        expect(r.afterFailure.isQueued).to.equal(false);
        expect(r.afterFailure.queueTimeoutsArmed).to.equal(0);
        expect(r.afterFailure.nextHeight).to.equal(r.startHeight);
    });

    it("a timestamp check of the block's validation that no RPC provider answers → fatal through the runtime's error funnel; the dequeued block is not put back and not applied", async () => {
        const r = await runExecutorWithFailingValidationRead(
            "hasInvalidTimestamp",
            "transport"
        );
        await MathTestSession.settleDetached({
            expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
        });
        // one read failed at the transport and none was asked again
        expect(r.observation.chain.failureCodes).to.deep.equal([
            "ECONNREFUSED"
        ]);
        expect(r.observation.chain.reads).to.equal(1);
        expect(r.dequeued).to.equal(true);
        expect(r.afterFailure.threw).to.equal(true);
        expect(r.afterFailure.isQueued).to.equal(false);
        expect(r.afterFailure.queueTimeoutsArmed).to.equal(0);
        expect(r.afterFailure.nextHeight).to.equal(r.startHeight);
    });

    it("a calldata recovery read of the block's validation that no RPC provider answers → fatal through the runtime's error funnel; the dequeued block is not put back and not applied", async () => {
        const r = await runExecutorWithFailingValidationRead(
            "recovery",
            "transport"
        );
        await MathTestSession.settleDetached({
            expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
        });
        // one read failed at the transport and none was asked again; the
        // recovery follows the validation's own read, which passed
        expect(r.observation.chain.failureCodes).to.deep.equal([
            "ECONNREFUSED"
        ]);
        expect(r.observation.chain.reads).to.equal(2);
        expect(r.dequeued).to.equal(true);
        expect(r.afterFailure.threw).to.equal(true);
        expect(r.afterFailure.isQueued).to.equal(false);
        expect(r.afterFailure.queueTimeoutsArmed).to.equal(0);
        expect(r.afterFailure.nextHeight).to.equal(r.startHeight);
    });

    it("an inbound message block check of the block's validation whose chain read no RPC provider answers → fatal through the runtime's error funnel; the dequeued block is not put back and not judged", async () => {
        const r = await runExecutorWithFailingValidationRead(
            "isUncommittedInboundMessageBlock",
            "transport"
        );
        await MathTestSession.settleDetached({
            expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
        });
        // one read failed at the transport and none was asked again
        expect(r.observation.chain.failureCodes).to.deep.equal([
            "ECONNREFUSED"
        ]);
        expect(r.observation.chain.reads).to.equal(1);
        expect(r.dequeued).to.equal(true);
        expect(r.afterFailure.threw).to.equal(true);
        expect(r.afterFailure.isQueued).to.equal(false);
        expect(r.afterFailure.queueTimeoutsArmed).to.equal(0);
        expect(r.afterFailure.nextHeight).to.equal(r.startHeight);
    });

    it("an author check whose chain read of the participants fails throws a chain read failure, and answers when the read does", async () => {
        const r = await runAuthorCheckWithFailingChainRead("transport");
        await MathTestSession.settleDetached({
            expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
        });
        expect(r.runs).to.deep.equal(["ChainReadFailedError", "true"]);
        expect(r.observation.chain.failureCodes).to.deep.equal([
            "ECONNREFUSED"
        ]);
    });

    it("an author check whose chain read of the participants reverts is an answer: the revert propagates", async () => {
        const r = await runAuthorCheckWithFailingChainRead("revert");
        expect(r.runs[0]).to.not.equal("ChainReadFailedError");
        expect(r.observation.chain.failureCodes).to.deep.equal([
            "CALL_EXCEPTION"
        ]);
    });

    it("the participant strategy's wrong-genesis read of the chain's snapshot that gets no answer fails with the chain read failure", async () => {
        const r = await runWrongGenesisWithFailingChainRead(
            "participant",
            "transport"
        );
        await MathTestSession.settleDetached({
            expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
        });
        expect(r.outcome).to.equal("ChainReadFailedError:");
        expect(r.observation.chain.failureCodes).to.deep.equal([
            "ECONNREFUSED"
        ]);
    });

    it("the participant strategy's wrong-genesis read of the chain's snapshot that reverts is an answer: the revert propagates", async () => {
        const r = await runWrongGenesisWithFailingChainRead(
            "participant",
            "revert"
        );
        expect(r.outcome).to.equal("Error:CALL_EXCEPTION");
        expect(r.observation.chain.failureCodes).to.deep.equal([
            "CALL_EXCEPTION"
        ]);
    });

    it("the spectating strategy's wrong-genesis read of the chain's snapshot that gets no answer fails with the chain read failure", async () => {
        const r = await runWrongGenesisWithFailingChainRead(
            "spectating",
            "transport"
        );
        await MathTestSession.settleDetached({
            expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
        });
        expect(r.outcome).to.equal("ChainReadFailedError:");
        expect(r.observation.chain.failureCodes).to.deep.equal([
            "ECONNREFUSED"
        ]);
    });

    it("the spectating strategy's wrong-genesis read of the chain's snapshot that reverts is an answer: the revert propagates", async () => {
        const r = await runWrongGenesisWithFailingChainRead(
            "spectating",
            "revert"
        );
        expect(r.outcome).to.equal("Error:CALL_EXCEPTION");
        expect(r.observation.chain.failureCodes).to.deep.equal([
            "CALL_EXCEPTION"
        ]);
    });

    it("a timestamp check of the block's validation that reverts is an answer, not a chain read failure: the executor throws the revert, which is fatal as any internal failure, and the dequeued block stays out of the queue", async () => {
        const r = await runExecutorWithFailingValidationRead(
            "hasInvalidTimestamp",
            "revert"
        );
        await MathTestSession.settleDetached({
            expectedErrorIncludes: "CALL_EXCEPTION"
        });
        expect(r.observation.chain.failureCodes).to.deep.equal([
            "CALL_EXCEPTION"
        ]);
        expect(r.dequeued).to.equal(true);
        expect(r.afterFailure.threw).to.equal(true);
        expect(r.afterFailure.isQueued).to.equal(false);
        expect(r.afterFailure.queueTimeoutsArmed).to.equal(0);
        expect(r.afterFailure.nextHeight).to.equal(r.startHeight);
    });

    it("a drain that dequeues a stored copy still drains the queued next block", async () => {
        await assertStoredTipCopyDrainsNextBlock(
            MathTestSession.getHarness(),
            "ingested"
        );
    });

    it("a source probe whose proof goes through a window still in its kill period gets no verdict: the source is asked once and not blacklisted, and the block is dropped", async () => {
        const f = new QueueIntakeFixture();
        await f.start();
        expect(await probeJunkSourceAcrossUnreducedWindow(f)).to.deep.equal({
            verdict: SyncVerdict.Abstained,
            isKillPeriodOpen: true,
            supplierRequests: 1,
            isSupplierBlacklisted: false,
            isQueued: false
        });
    });

    it("an absent sender's gossip whose proof goes through a window still in its kill period gets no verdict: the sender is asked once and not blacklisted, and nothing is queued", async () => {
        expect(await stageAbsentGossipAcrossUnreducedWindow()).to.deep.equal({
            isKillPeriodOpen: true,
            completedIntakes: 1,
            completedSyncs: 1,
            networkEntries: 0,
            outsiderRequests: 1,
            outsiderBlacklisted: false,
            eligibility: SourceEligibility.ABSENT
        });
    });

    it("sync succeeds but the sender is still absent: blacklisted with no queue entry", async () => {
        await assertOutsiderProofDoesNotAdmitCopy("success");
    });

    it("an intake-gate sync whose payload fails validation blacklists the sender through the sync with no queue entry", async () => {
        await assertOutsiderProofDoesNotAdmitCopy("invalid");
    });

    it("an oversized verified eligibility cache does not expand the N-source allowance", async () => {
        const f = new QueueIntakeFixture();
        await f.start();
        try {
            const eligible = await f.h.execOnHost(
                f.h.getPeer(0),
                (sm, { sources }) => {
                    sm.membershipService.publishOffChainEligibility(sources);
                    return sources.map((source) =>
                        sm.membershipService.getCachedSourceEligibility(source)
                    );
                },
                { sources: f.strangers }
            );
            expect(eligible).to.deep.equal([
                SourceEligibility.ELIGIBLE,
                SourceEligibility.ELIGIBLE,
                SourceEligibility.ELIGIBLE
            ]);
            await f.receive(f.strangers[0]);
            await f.receive(f.strangers[1]);
            const before = await f.retention();
            await f.receive(f.strangers[2]);
            expect(before?.sourceCount).to.equal(2);
            expect(await f.retention()).to.deep.equal(before);
            expect((await f.observation()).chainReads).to.equal(0);
            expect((await f.observation()).syncRequests).to.equal(0);
            expect(
                await f.control.query.isBlacklisted(f.strangers[2]).request()
            ).to.equal(false);
        } finally {
            await f.close();
        }
    });

    it("deployment cache separates a small maximum from default and reuses the small deployment", async () => {
        const first = await assertDeployedMaximum(7);
        await MathTestSession.reset();
        const defaultManager = await assertDeployedMaximum();
        expect(defaultManager).not.to.equal(first);
        await MathTestSession.reset();
        expect(await assertDeployedMaximum(7)).to.equal(first);
    });

    it("eligible source bypasses refresh and sync before queue retention", async () => {
        const f = new QueueIntakeFixture();
        await f.start();
        try {
            expect(await f.receive()).to.equal(true);
            const entry = await f.retention();
            expect(entry?.perSource).to.deep.equal([
                { source: f.h.getPeer(1).address, count: 1 }
            ]);
            expect((await f.observation()).chainReads).to.equal(0);
            expect((await f.observation()).syncRequests).to.equal(0);
        } finally {
            await f.close();
        }
    });

    it("wrong channel is rejected before sender refresh or retention, and its sender is blacklisted", async () => {
        const f = new QueueIntakeFixture();
        await f.start({ wrongChannel: true });
        try {
            // the intake judged the sender itself
            expect(await f.receive(f.strangers[0])).to.equal(true);
            expect(
                await f.control.query.isBlacklisted(f.strangers[0]).request()
            ).to.equal(true);
            expect(await f.retention()).to.equal(null);
            expect((await f.observation()).chainReads).to.equal(0);
        } finally {
            await f.close();
        }
    });

    it("forged author is rejected before sender refresh or retention, and its sender is blacklisted", async () => {
        const f = new QueueIntakeFixture();
        await f.start({ forgedAuthor: true });
        try {
            // the intake judged the sender itself
            expect(await f.receive(f.strangers[0])).to.equal(true);
            expect(
                await f.control.query.isBlacklisted(f.strangers[0]).request()
            ).to.equal(true);
            expect(await f.retention()).to.equal(null);
            expect((await f.observation()).chainReads).to.equal(0);
        } finally {
            await f.close();
        }
    });

    it("an unknown copy whose source eligibility read no RPC provider answers is fatal: the existing honest contribution is kept, the sender is not blacklisted and no sync is asked", async () => {
        const f = new QueueIntakeFixture();
        await f.start({ failMembership: "chainRead" });
        try {
            await f.receive();
            const before = await f.retention();
            await expect(f.receive(f.strangers[0])).to.be.rejectedWith(
                CHAIN_READ_FAILED_MESSAGE
            );
            await MathTestSession.settleDetached({
                expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
            });
            expect(await f.retention()).to.deep.equal(before);
            expect((await f.observation()).syncRequests).to.equal(0);
            expect(
                await f.control.query.isBlacklisted(f.strangers[0]).request()
            ).to.equal(false);
        } finally {
            await f.close();
        }
    });

    it("malformed block confirmations of peers, of any shape, are no internal failure: each sender is blacklisted and the runtime keeps running", async () => {
        const f = new QueueIntakeFixture();
        await f.start();
        try {
            expect(await f.receiveMalformed()).to.deep.equal(
                MALFORMED_CONFIRMATIONS.map(() => true)
            );
            await MathTestSession.settleDetached();
        } finally {
            await f.close();
        }
    });

    // the next encoded size: ABI encoding pads to words
    const WORD = 32;

    it("an authentic block of exactly the chain's dispute cap is queued; one ABI word more and it is dropped and its sender blacklisted", async () => {
        const f = new QueueIntakeFixture();
        await f.start();
        try {
            const maxBlockBytes = Number(
                await f.h.channelManager.getMaxEncodedDisputeBytes()
            );
            expect(await f.receiveBlockOfSize(maxBlockBytes)).to.deep.equal({
                isQueued: true,
                isSenderBlacklisted: false
            });
            expect(
                await f.receiveBlockOfSize(maxBlockBytes + WORD)
            ).to.deep.equal({ isQueued: false, isSenderBlacklisted: true });
        } finally {
            await f.close();
        }
    });

    it("with a configured MAX_BLOCK_BYTES that value is the limit: a block of exactly it is queued, one ABI word more is dropped and its sender blacklisted", async () => {
        const maxBlockBytes = 4_000;
        const f = new QueueIntakeFixture();
        await f.start({ maxBlockBytes });
        try {
            expect(await f.receiveBlockOfSize(maxBlockBytes)).to.deep.equal({
                isQueued: true,
                isSenderBlacklisted: false
            });
            expect(
                await f.receiveBlockOfSize(maxBlockBytes + WORD)
            ).to.deep.equal({ isQueued: false, isSenderBlacklisted: true });
        } finally {
            await f.close();
        }
    });

    it("an authentic block with junk confirmation signatures or with coordinates above the safe integers is no internal failure: the runtime keeps running", async () => {
        const f = new QueueIntakeFixture();
        await f.start();
        try {
            expect(await f.receiveWithJunkSignatures()).to.equal(true);
            expect(await f.retention()).to.not.equal(null);
            const { hash } = await f.receiveFutureBlock(2n ** 255n);
            expect(
                await f.control.query.isBlockQueued(hash).request()
            ).to.equal(true);
            await MathTestSession.settleDetached();
        } finally {
            await f.close();
        }
    });

    it("an internal failure of the source eligibility refresh at intake is fatal: the sender is not blacklisted, nothing is queued and no sync is asked", async () => {
        const f = new QueueIntakeFixture();
        await f.start({ failMembership: "internal" });
        try {
            await expect(f.receive(f.strangers[0])).to.be.rejectedWith(
                INJECTED_MEMBERSHIP_INTERNAL_FAILURE
            );
            await MathTestSession.settleDetached({
                expectedErrorIncludes: INJECTED_MEMBERSHIP_INTERNAL_FAILURE
            });
            expect(await f.retention()).to.equal(null);
            expect((await f.observation()).syncRequests).to.equal(0);
            expect(
                await f.control.query.isBlacklisted(f.strangers[0]).request()
            ).to.equal(false);
        } finally {
            await f.close();
        }
    });

    it("an expired queued block that both participant sources prove → each source is asked once and keeps its connection, and the entry runs once: one stored merge, one processed notification", async () => {
        const probed = await probeTwoQueuedSources(
            MathTestSession.getHarness(),
            "bothProve"
        );
        expect(probed.isQueued, "premise - the block was queued").to.equal(
            true
        );
        expect(
            probed.finalHeight,
            "premise - the probed block stays above the final point"
        ).to.be.lessThan(probed.blockHeight);
        expect(probed.syncVerdicts).to.deep.equal([
            SyncVerdict.Verified,
            SyncVerdict.Verified
        ]);
        expect(probed.scheduledExecutions).to.equal(1);
        expect(probed.storedMerges).to.equal(1);
        expect(probed.processedNotifications).to.equal(1);
        expect(probed.broadcasts).to.equal(0);
        expect(probed.isProvingSourceBlacklisted).to.equal(false);
        expect(probed.isFailingSourceBlacklisted).to.equal(false);
        expect(probed.isAborted).to.equal(false);
    });

    it("an expired queued block that one participant source proves and the other answers with an undecodable payload → the failing source is blacklisted, the proving one is not, and the spectator aborts without running the entry", async () => {
        const probed = await probeTwoQueuedSources(
            MathTestSession.getHarness(),
            "oneRejected"
        );
        expect(probed.isQueued, "premise - the block was queued").to.equal(
            true
        );
        expect(
            probed.finalHeight,
            "premise - the probed block stays above the final point"
        ).to.be.lessThan(probed.blockHeight);
        expect(probed.syncVerdicts).to.deep.equal([
            SyncVerdict.Verified,
            SyncVerdict.Rejected
        ]);
        expect(probed.scheduledExecutions).to.equal(0);
        expect(probed.isProvingSourceBlacklisted).to.equal(false);
        expect(probed.isFailingSourceBlacklisted).to.equal(true);
        // a participant is at fault: a spectator aborts
        expect(probed.isAborted).to.equal(true);
    });

    it("a second queued block expires while the source of the first is being asked → it waits in the queue with no second sync, and the one answer that proves both catches the spectator up", async () => {
        const h = MathTestSession.getHarness();
        const probed = await probeOverlappingExpiries(h, "covered");
        const source = h.getPeer(1).address;
        expect(probed).to.deep.equal({
            targetsDuringRound: [source],
            isSecondWaiting: true,
            targets: [source],
            syncVerdicts: [SyncVerdict.Verified],
            isCaughtUp: true,
            areSourcesBlacklisted: [false, false]
        });
    });

    it("a second queued block expires while the source of the first is being asked, and the answer does not reach it → its own source is asked only after that round, and the spectator catches up", async () => {
        const h = MathTestSession.getHarness();
        const probed = await probeOverlappingExpiries(h, "beyond");
        const firstSource = h.getPeer(1).address;
        const secondSource = h.getPeer(0).address;
        expect(probed).to.deep.equal({
            targetsDuringRound: [firstSource],
            isSecondWaiting: true,
            targets: [firstSource, secondSource],
            syncVerdicts: [SyncVerdict.Verified, SyncVerdict.Verified],
            isCaughtUp: true,
            areSourcesBlacklisted: [false, false]
        });
    });

    it("two queued blocks expire and their only source fails the one request → the source is asked once and spends one strike, and both blocks are dropped", async () => {
        const h = MathTestSession.getHarness();
        expect(await probeSilentSource(h)).to.deep.equal({
            targets: [h.getPeer(1).address],
            addedStrikes: 1,
            areQueued: [false, false],
            isSourceBlacklisted: false
        });
    });

    it("the queue is paused and resumed while an expired block waits for the source of another → the block gets a full agreement time again: its source is not asked at the end of that round", async () => {
        const h = MathTestSession.getHarness();
        expect(await freezeDuringProbe(h)).to.deep.equal({
            targets: [h.getPeer(1).address],
            isQueued: true,
            armedTimeouts: 1
        });
    });

    it("an expired queued block's probe whose sync application throws on the requester's side → the internal failure is fatal, the source gets no verdict and the entry is not run", async () => {
        const probed = await probeWithThrowingSync(
            MathTestSession.getHarness(),
            async () =>
                await MathTestSession.settleDetached({
                    expectedErrorIncludes: "stubbed sync application failure"
                })
        );
        expect(probed.isQueued, "premise - the block was queued").to.equal(
            true
        );
        expect(probed.thrownApplications).to.equal(1);
        expect(probed.scheduledExecutions).to.equal(0);
        expect(probed.isSourceBlacklisted).to.equal(false);
    });

    it("sync with no sender transport ends intake with a counted close, no blacklist and no queued block", async () => {
        const f = new QueueIntakeFixture();
        await f.start();
        try {
            expect(await f.receive(f.strangers[0])).to.equal(true);
            expect((await f.observation()).syncRequests).to.equal(0);
            expect((await f.observation()).completedSyncs).to.equal(1);
            expect(await f.retention()).to.equal(null);
            // the failed request is the sync's counted close, not a verdict
            expect(
                await f.control.query.isBlacklisted(f.strangers[0]).request()
            ).to.equal(false);
            expect(
                await f.control.query.getStrikes(f.strangers[0]).request()
            ).to.equal(1);
        } finally {
            await f.close();
        }
    });

    it("an absent sender still in its own initial sync answers the intake sync for its block's height that it is still syncing: blacklisted with no strike, no queued block, the participant requester stays participating", async () => {
        await assertSyncingAbsentSenderBlacklisted();
    });

    it("a queued block's source still in its own initial sync answers the expiry probe for the block's height that it is still syncing: blacklisted with no strike, the participant requester stays participating", async () => {
        const h = MathTestSession.getHarness();
        const probed = await probeSyncingQueuedSource(h);
        expect(probed).to.deep.equal({
            wasQueued: true,
            strikesBefore: 0,
            strikesAfter: 0,
            isBlacklisted: true,
            requesterStatus: Status.PARTICIPATING
        });
    });

    describe("waiting without a running timeout", function () {
        it("a block queued before a freeze and one that arrives during it → no timeout runs while frozen; after the unfreeze each gets a full agreement time, no source is asked and both stay queued", async function () {
            const f = new QueueIntakeFixture();
            await f.start();
            const agreementTimeMs = await f.h.execOnHost(
                f.h.getPeer(0),
                (sm) => sm.timeConfig.agreementTime * 1000
            );
            try {
                expect(await queueThroughFreeze(f)).to.deep.equal({
                    timeoutsWhileFrozen: 0,
                    delaysAfterMs: [agreementTimeMs, agreementTimeMs],
                    queuedWhileFrozen: [true, true],
                    queuedAfter: [true, true],
                    syncRequests: 0
                });
            } finally {
                await f.close();
            }
        });

        it("a block queued on a fork that is disputed and reduced → the reduction clears it: nothing stays queued or paused, and its source is never asked", async function () {
            expect(
                await queueThroughReduction(MathTestSession.getHarness())
            ).to.deep.equal({
                isQueuedBefore: true,
                isQueuedAfter: false,
                pausedForks: 0,
                syncRequests: 0
            });
        });

        it("the queue timeout of a block that an initial participant got before its opening event → not fatal, its source is neither asked nor blacklisted and the block stays queued; the opening's install then applies it", async function () {
            const { timeout, pending, openingErrors, opened } =
                await queueTimeoutBeforeOpening(MathTestSession.getHarness());
            expect(timeout).to.deep.equal({ ran: 1, errors: [] });
            expect(pending).to.deep.equal({
                status: Status.OPENED,
                isQueued: true,
                syncRequests: 0,
                isSourceBlacklisted: false
            });
            expect(openingErrors).to.deep.equal([]);
            expect(opened).to.deep.equal({
                status: Status.PARTICIPATING,
                isQueued: false,
                syncRequests: 0,
                isSourceBlacklisted: false
            });
        });
    });

    describe("waiting at the milestone block bound", function () {
        it("a posted block for the next height at a full last milestone → kept in the queue and not executed", async function () {
            const { postNext, tip } = await stageQueueAtBound(
                MathTestSession.getHarness()
            );
            expect(await postNext()).to.deep.equal({
                isQueued: true,
                tipHash: tip.hash,
                isAtBound: true
            });
        });

        it("a queued block that reaches its expiry at a full last milestone → kept in the queue and not executed, its source neither asked nor blacklisted", async function () {
            const h = MathTestSession.getHarness();
            const { observer, writer, next, tip, readKeptAfter } =
                await stageQueueAtBound(h);
            const { stub, query } = h.control(observer);
            await stub.observeAdmission().request();
            const timeouts = await h.rpcStub.holdScheduledTasks(
                observer.index,
                QUEUE_TIMEOUT
            );
            try {
                const kept = await readKeptAfter(async () => {
                    await stub
                        .putBackExpiredNetworkEntry(
                            next.encodedBlockConfirmation,
                            writer.address
                        )
                        .request();
                    expect(await timeouts.runNext()).to.deep.equal({
                        ran: 1,
                        errors: []
                    });
                });
                expect(kept).to.deep.equal({
                    isQueued: true,
                    tipHash: tip.hash,
                    isAtBound: true
                });
                expect(
                    (await stub.getAdmissionObservation().request())
                        .syncRequests
                ).to.equal(0);
                expect(
                    await query.isBlacklisted(writer.address).request()
                ).to.equal(false);
            } finally {
                await timeouts.release(false);
                await stub.restoreAdmissionObservation().request();
            }
        });

        it("a queued block above the next height that reaches its expiry at a full last milestone → kept in the queue with a new timeout, its source neither asked nor blacklisted", async function () {
            const h = MathTestSession.getHarness();
            const { observer, writer, buildBlockAfterNext } =
                await stageQueueAtBound(h);
            const ahead = await buildBlockAfterNext();
            const { stub, query } = h.control(observer);
            await stub.observeAdmission().request();
            const timeouts = await h.rpcStub.holdScheduledTasks(
                observer.index,
                QUEUE_TIMEOUT
            );
            try {
                await stub
                    .putBackExpiredNetworkEntry(
                        ahead.encodedConfirmation,
                        writer.address
                    )
                    .request();
                expect(await timeouts.runNext()).to.deep.equal({
                    ran: 1,
                    errors: []
                });
                expect({
                    isQueued: await query.isBlockQueued(ahead.hash).request(),
                    newTimeouts: await timeouts.heldCount(),
                    syncRequests: (
                        await stub.getAdmissionObservation().request()
                    ).syncRequests,
                    isSourceBlacklisted: await query
                        .isBlacklisted(writer.address)
                        .request()
                }).to.deep.equal({
                    isQueued: true,
                    newTimeouts: 1,
                    syncRequests: 0,
                    isSourceBlacklisted: false
                });
            } finally {
                await timeouts.release(false);
                await stub.restoreAdmissionObservation().request();
            }
        });

        it("a late signature that makes the tip final at a full last milestone → merged, the proof compacts below the bound and the kept posted block runs", async function () {
            const h = MathTestSession.getHarness();
            const { postNext, sendLateTipSignature, read, next } =
                await stageQueueAtBound(h);
            await postNext();
            await sendLateTipSignature();
            await waitFor(
                async () => (await read()).tipHash === next.hash,
                h.event.protocolEventTimeoutMs()
            );
            expect(await read()).to.deep.equal({
                isQueued: false,
                tipHash: next.hash,
                isAtBound: false
            });
        });
    });

    describe("waiting while the fork is frozen", function () {
        it("a posted block of the next writer during a freeze → kept with its posting time and not executed; after the unfreeze it runs", async function () {
            const h = MathTestSession.getHarness();
            const staged = await stageFrozenQueue(h);
            const { block, onChainTimestamp } = await staged.postNextUnseen();
            await staged.waitUntilPaused(block.hash);
            expect(
                (await staged.readQueued(block.hash))?.onChainTimestamp
            ).to.equal(onChainTimestamp);
            expect((await staged.readStored(block.hash)).isRetained).to.equal(
                false
            );
            await staged.endFreeze();
            await staged.waitUntilStored(block.hash);
            expect(await staged.readQueued(block.hash)).to.equal(null);
        });

        it("a late signature for a stored block of a frozen proof → held in the queue and not merged; after the unfreeze it merges", async function () {
            const h = MathTestSession.getHarness();
            const staged = await stageFrozenQueue(h);
            const { stored, offlineAddress } = staged;
            await staged.sendLateStoredSignature();
            await staged.waitUntilPaused(stored.hash);
            expect(
                (await staged.readStored(stored.hash)).signers
            ).to.not.include(offlineAddress);
            await staged.endFreeze();
            await waitFor(
                async () =>
                    (await staged.readStored(stored.hash)).signers.includes(
                        offlineAddress
                    ),
                h.event.protocolEventTimeoutMs()
            );
            expect(await staged.readQueued(stored.hash)).to.equal(null);
        });

        it("two consecutive blocks queued during a freeze → after the unfreeze the later one gets one full agreement time and both execute in order", async function () {
            const outcome = await runQueueAfterFreeze(
                MathTestSession.getHarness()
            );
            expect(outcome.storedWhileFrozen).to.deep.equal([false, false]);
            expect(outcome.executionOrder).to.deep.equal([0, 1]);
            expect(outcome.laterBlockDelayMs).to.equal(outcome.agreementTimeMs);
        });

        it("a block delivered while the own dispute is in work → not signed, not stored and paused in the queue, also once the dispute is sent", async function () {
            const { whileInWork, isDisputeSent, afterSent, authorAddress } =
                await deliverBlockDuringOwnDispute(
                    MathTestSession.getHarness()
                );
            const waiting = {
                isPaused: true,
                isStored: false,
                isSignedByDisputer: false
            };
            expect(whileInWork).to.deep.include(waiting);
            expect(whileInWork.sources).to.include(authorAddress);
            expect(isDisputeSent).to.equal(true);
            expect(afterSent).to.deep.include(waiting);
        });
    });

    describe("an absent sender that joins while it proves its block", function () {
        it("a block still to be processed after the proof → its copy continues normal validation: the author's double signature is detected", async function () {
            const admitted = await admitJoinedSender(
                MathTestSession.getHarness(),
                "equivocated"
            );
            try {
                expect(admitted.eligibilityBefore).to.equal(
                    SourceEligibility.ABSENT
                );
                expect(admitted.isQueuedBeforeProof).to.equal(false);
                expect(admitted.syncRequests).to.equal(1);
                expect(admitted.provenSources).to.equal(1);
                expect(await admitted.waitForAuthorFraudProof()).to.equal(
                    String(
                        toSolidityFraudProofType(FraudProofType.BlockDoubleSign)
                    )
                );
            } finally {
                await admitted.restore();
            }
        });

        it("a missed block on a fork frozen by the own dispute → admitted, not stored, and it waits in the paused queue", async function () {
            const h = MathTestSession.getHarness();
            const admitted = await admitJoinedSender(h, "missedWhileFrozen");
            try {
                expect(admitted.eligibilityBefore).to.equal(
                    SourceEligibility.ABSENT
                );
                expect(admitted.isQueuedBeforeProof).to.equal(false);
                expect(admitted.syncRequests).to.equal(1);
                expect(admitted.provenSources).to.equal(1);
                expect(admitted.isStored).to.equal(false);
                expect(admitted.paused).to.deep.equal({
                    isPaused: true,
                    sources: [admitted.joiner.address]
                });
                expect(
                    await h
                        .control(admitted.observer)
                        .query.isBlacklisted(admitted.joiner.address)
                        .request()
                ).to.equal(false);
            } finally {
                await admitted.restore();
            }
        });
    });

    describe("posted calldata keeps its strategy through the queue", function () {
        it("a queued copy that merged a gossip copy → the gossip source is cut and a forced check is requested", async function () {
            const h = MathTestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            const writerAddress = await h
                .control(observer)
                .query.getNextToWrite()
                .request();
            const writer = h.peers.find((p) => p.address === writerAddress)!;
            const colluder = h.peers.find(
                (p) => p.index !== observer.index && p.index !== writer.index
            )!;
            // blocks one and two are stored: the writer's next height is 3
            const tasks = await h.rpcStub.recordScheduledTasks(observer.index, {
                suppressPrefix: "timeoutParticipant"
            });
            // park the queue drain so both copies pool into one entry
            const held = await h.rpcStub.holdScheduledTasks(
                observer.index,
                "BlockQueueManager.tryExecuteFromQueue"
            );
            try {
                const { encodedSignedBlock } =
                    await h.byzantine.postJunkCalldataOnChain(writer.index, {
                        height: 3,
                        authentic: true,
                        previousBlockHash: id("not the head") as Hash
                    });
                await waitFor(
                    async () =>
                        (await h
                            .control(observer)
                            .query.getBlockCalldataTimestamp(
                                forkId,
                                3,
                                writer.address
                            )
                            .request()) !== null,
                    h.event.protocolEventTimeoutMs()
                );
                // the same block, now as a gossip copy from another peer
                await h
                    .control(observer)
                    .transition.ingestBlockConfirmation(
                        Codec.encode(
                            {
                                signedBlock: Codec.decode(
                                    encodedSignedBlock,
                                    Type.SignedBlock
                                ),
                                signatures: []
                            },
                            Type.BlockConfirmation
                        ) as string,
                        {
                            origin: BlockOrigin.NETWORK,
                            senderAddress: colluder.address
                        }
                    )
                    .request();
                await held.release(true);

                // calldata behaviour: the unlinked rejection asks for the check
                await waitFor(
                    async () =>
                        (await tasks.tasks()).some(
                            (task) =>
                                task.taskName ===
                                `timeoutParticipantAfterPostedBlockRejected - fork ${forkId} - block 3 - participant ${writer.address}`
                        ),
                    h.event.hostExecTimeoutMs()
                );
                // participant behaviour: the merged gossip source is cut
                await waitFor(
                    async () =>
                        await h.execOnHost(
                            observer,
                            (sm, args) =>
                                sm.p2pManager.isBlacklisted(args.colluder),
                            { colluder: colluder.address }
                        ),
                    h.event.hostExecTimeoutMs()
                );
            } finally {
                await held.release(false);
                await tasks.restore();
            }
        });

        it("posted calldata queued above the next height → restored, then judged as calldata once its height is next", async function () {
            const h = MathTestSession.getHarness();
            // the entry has to stay queued while the intermediate block is
            // authored, and the queue window is agreementTime
            await h.lifecycle.start(3, 2, {
                timeConfig: {
                    p2pTime: 2,
                    agreementTime: 12,
                    chainFallbackTime: 3,
                    evidenceTime: 6
                }
            });
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            const author = h.getPeer(2);
            // blocks one and two are stored: height 4 is above the next height 3
            const tasks = await h.rpcStub.recordScheduledTasks(observer.index, {
                suppressPrefix: "timeoutParticipant"
            });
            const requested = async () =>
                (await tasks.tasks()).filter((task) =>
                    task.taskName.startsWith(
                        "timeoutParticipantAfterPostedBlockRejected"
                    )
                );
            try {
                await h.byzantine.postJunkCalldataOnChain(author.index, {
                    height: 4,
                    authentic: true,
                    previousBlockHash: id("not the head") as Hash
                });
                await waitFor(
                    async () =>
                        (await h
                            .control(observer)
                            .query.getBlockCalldataTimestamp(
                                forkId,
                                4,
                                author.address
                            )
                            .request()) !== null,
                    h.event.protocolEventTimeoutMs()
                );
                // above the next height: queued, not judged
                expect(await requested()).to.deep.equal([]);

                await h.transition.advanceState({ count: 1 });
                await waitFor(
                    async () =>
                        (await requested()).some(
                            (task) =>
                                task.taskName ===
                                `timeoutParticipantAfterPostedBlockRejected - fork ${forkId} - block 4 - participant ${author.address}`
                        ),
                    h.event.hostExecTimeoutMs()
                );
            } finally {
                await tasks.restore();
            }
        });
    });

    describe("past blocks", function () {
        it("gossip: a genuine block at a free height below the next height → dropped: not queued, stored or executed, no sync probe, no source cut, no fraud proof", async function () {
            const h = MathTestSession.getHarness();
            const { observer, source, forkId, pruned, prunedHeights } =
                await stagePrunedObserver(h, { stripStoredHead: false });
            const control = h.control(observer);
            // premise - height 1 is free below the next height: the proof
            // pruned every block below its final point 3
            expect(prunedHeights).to.deep.equal([0, 1, 2]);
            expect(
                await control.query.getNextBlockHeight(forkId).request()
            ).to.equal(4);
            const restoreSync = await h.rpcStub.recordSpectateSync(
                observer.index,
                { forward: false }
            );
            try {
                expect(
                    await control.transition
                        .ingestBlockConfirmation(
                            pruned.encodedBlockConfirmation,
                            {
                                origin: BlockOrigin.NETWORK,
                                senderAddress: source.address
                            }
                        )
                        .request()
                ).to.equal(true);
                expect(
                    await control.query.isBlockQueued(pruned.hash).request()
                ).to.equal(false);
                expect(
                    await control.query.getBlockHashAt(forkId, 1).request()
                ).to.equal(null);
                expect(
                    await control.query.getNextBlockHeight(forkId).request()
                ).to.equal(4);
                expect(
                    await h.rpcStub.spectateSyncCallCount(observer.index)
                ).to.equal(0);
            } finally {
                await restoreSync();
            }
            for (const peer of h.peers) {
                expect(
                    await control.query.isBlacklisted(peer.address).request()
                ).to.equal(false);
                expect(
                    await control.query
                        .getFraudProofType(peer.address)
                        .request()
                ).to.equal(null);
            }
        });

        it("gossip: a stored block below the next height carrying signatures the observer lacks → still merges them", async function () {
            const h = MathTestSession.getHarness();
            const { observer, source, forkId, head } =
                await stagePrunedObserver(h, { stripStoredHead: true });
            const control = h.control(observer);
            const signers = async () =>
                (await control.query.getBlockByHeight(forkId, 2).request())!
                    .confirmationSignerAddresses;
            // premise - the stored head is below the next height and lacks
            // the confirmations the full copy carries
            expect(
                await control.query.getNextBlockHeight(forkId).request()
            ).to.equal(3);
            expect(await signers()).to.deep.equal([]);
            expect(head.confirmationSignerAddresses).to.not.be.empty;

            expect(
                await control.transition
                    .ingestBlockConfirmation(head.encodedBlockConfirmation, {
                        origin: BlockOrigin.NETWORK,
                        senderAddress: source.address
                    })
                    .request()
            ).to.equal(true);
            await waitFor(
                async () =>
                    (await signers()).length ===
                    head.confirmationSignerAddresses.length,
                h.event.protocolEventTimeoutMs()
            );
            expect(await signers()).to.have.members(
                head.confirmationSignerAddresses
            );
            expect(
                await control.query.isBlacklisted(source.address).request()
            ).to.equal(false);
        });

        it("pipeline: a live entry at a free height below the next height → settled as past before validation: no deviation hook, restore, disconnect or dispute", async function () {
            const h = MathTestSession.getHarness();
            const { observer, forkId } = await stagePrunedObserver(h, {
                stripStoredHead: false
            });
            // a participant's block at the pruned height 2 (not block one,
            // which is judged against block zero); its link cannot be judged
            // without the history the proof pruned
            const encoded = await factory.buildAndEncodeBlock(observer.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: 2,
                    participant: observer.address as Address
                },
                previousBlockHash: factory.hash()
            });

            const r = await h
                .control(observer)
                .validation.runBlockIngest(encoded)
                .request();

            expect(r.threw).to.equal(null);
            expect(r.keepConnection).to.equal(true);
            expect(r.firedHooks).to.deep.equal([]);
            expect(r.disconnectedAddresses).to.deep.equal([]);
            expect(r.disputedForkIds).to.deep.equal([]);
            expect(r.restoreQueuedEntryCalled).to.equal(false);
            expect(
                await h
                    .control(observer)
                    .query.getBlockHashAt(forkId, 2)
                    .request()
            ).to.equal(null);
        });

        it("queue expiry: a queued block whose height became free below the next height → dropped: no sync probe, no queue entry or stored block, no source cut, no fraud proof", async function () {
            const h = MathTestSession.getHarness();
            await withQueuedBlockMadePast(
                h,
                async ({
                    requester,
                    forkId,
                    hash,
                    premise,
                    queueTimeouts,
                    executions
                }) => {
                    const control = h.control(requester);
                    // premise - queued above the next height, then a compact
                    // sync left its height free below the next height
                    expect(premise).to.deep.equal({
                        beforeSync: { queued: true, nextHeight: 1 },
                        syncAccepted: true,
                        queued: true,
                        heldTimeouts: 1,
                        nextHeight: 4,
                        storedAtHeight: null
                    });
                    const restoreSync = await h.rpcStub.recordSpectateSync(
                        requester.index,
                        { forward: false }
                    );
                    try {
                        expect(await queueTimeouts.runHeld()).to.deep.equal({
                            ran: 1,
                            errors: []
                        });
                        // settled at expiry, not handed to queued execution
                        expect(await executions.heldCount()).to.equal(0);
                        expect(
                            await h.rpcStub.spectateSyncCallCount(
                                requester.index
                            )
                        ).to.equal(0);
                    } finally {
                        await restoreSync();
                    }
                    expect(
                        await control.query.isBlockQueued(hash).request()
                    ).to.equal(false);
                    expect(
                        await control.query
                            .getBlockHashAt(forkId, QUEUED_HEIGHT)
                            .request()
                    ).to.equal(null);
                    for (const peer of h.peers) {
                        expect(
                            await control.query
                                .isBlacklisted(peer.address)
                                .request()
                        ).to.equal(false);
                        expect(
                            await control.query
                                .getFraudProofType(peer.address)
                                .request()
                        ).to.equal(null);
                    }
                }
            );
        });

        it("restore: a dequeued entry whose height became free below the next height → settled as past: processed, not queued again, no new queue timeout", async function () {
            const h = MathTestSession.getHarness();
            await withQueuedBlockMadePast(
                h,
                async ({ requester, forkId, hash, premise, queueTimeouts }) => {
                    expect(premise).to.deep.equal({
                        beforeSync: { queued: true, nextHeight: 1 },
                        syncAccepted: true,
                        queued: true,
                        heldTimeouts: 1,
                        nextHeight: 4,
                        storedAtHeight: null
                    });
                    expect(
                        await restoreDequeuedEntry(h, requester, hash)
                    ).to.deep.equal({ queued: false });
                    await h.event.waitForBlockConfirmationProcessed({
                        peerIndex: requester.index,
                        blockHash: hash as Hash,
                        keepConnection: true
                    });
                    // a restore would have armed a second timeout
                    expect(await queueTimeouts.heldCount()).to.equal(1);
                    expect(
                        await h
                            .control(requester)
                            .query.getBlockHashAt(forkId, QUEUED_HEIGHT)
                            .request()
                    ).to.equal(null);
                }
            );
        });

        it("dispute replay at a free height below the next height → ignored: no hook, no linkage error, not stored", async function () {
            const h = MathTestSession.getHarness();
            const { observer, forkId } = await stagePrunedObserver(h, {
                stripStoredHead: false
            });
            const encoded = await factory.buildAndEncodeBlock(observer.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: 2,
                    participant: observer.address as Address
                },
                previousBlockHash: factory.hash()
            });

            const r = await h
                .control(observer)
                .validation.runBlockIngest(encoded, { strategy: "dispute" })
                .request();

            expect(r.threw).to.equal(null);
            expect(r.keepConnection).to.equal(true);
            expect(r.firedHooks).to.deep.equal([]);
            expect(r.fraudProofType).to.equal(null);
            expect(
                await h
                    .control(observer)
                    .query.getBlockHashAt(forkId, 2)
                    .request()
            ).to.equal(null);
        });
    });
});
