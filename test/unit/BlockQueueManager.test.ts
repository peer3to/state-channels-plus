import Block from "@/models/Block";
import { SourceEligibility } from "@/stateManager/membership/MembershipService";
import { BlockOrigin } from "@/storage/QueueStorage";
import { BlockConfirmationEthersType } from "@/types/ethers";
import type { Address, Hash } from "@/types/types";
import { Codec, sleep, Type } from "@/utils";
import * as factory from "@test/factory";
import { probeSyncingQueuedSource } from "@test/fixtures/MilestoneSyncStaging";
import {
    restoreDequeuedEntry,
    stagePrunedObserver,
    withQueuedBlockMadePast
} from "@test/fixtures/PastBlockStaging";
import { assertDeployedMaximum } from "@test/fixtures/QueueDeploymentFixture";
import {
    assertStoredTipCopyDrainsNextBlock,
    probeJunkSourceAcrossUnreducedWindow
} from "@test/fixtures/QueueDrainStaging";
import {
    QueueIntakeFixture,
    receiveWithExplicitStrategy,
    runExecutorWithFailingConfirmation
} from "@test/fixtures/QueueIntakeFixture";
import {
    assertOutsiderProofDoesNotAdmitCopy,
    assertSyncingAbsentSenderTakesOneStrike,
    stageAbsentGossipAcrossUnreducedWindow
} from "@test/fixtures/QueueNetworkRetentionFixture";
import {
    runAuthorCheckWithFailingChainRead,
    runExecutorWithFailingValidationRead,
    runWrongGenesisWithFailingChainRead
} from "@test/fixtures/ValidationReadFailureStaging";
import { MathTestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { id, ZeroHash } from "ethers";

// a copy committed on chain carries onChainTimestamp, so the queue judges it
// with the calldata strategy: the participant strategy plus the chain-only
// deviations. Both tests read that routing off its two observable effects.

describe("Unit: BlockQueueManager", () => {
    it("applies a sourceless proof block without charging scheduled network work", async () => {
        const f = new QueueIntakeFixture();
        const h = f.h;
        await h.lifecycle.start(2);
        const { observer, authored, forkId, startHeight } =
            await h.transition.authorNextBlockOffWireWait();
        const work = () =>
            h.execOnHost(
                observer,
                (sm) => sm.p2pManager.rpcRateLimiter.snapshot().blockWork
            );
        const before = await work();
        await h.transition.ingestBlockConfirmationWait({
            peerIndex: observer.index,
            blockConfirmation: Codec.decode(
                authored.encodedBlockConfirmation,
                Type.BlockConfirmation
            ),
            ingestOptions: { origin: BlockOrigin.PROOF },
            keepConnection: true
        });
        const stored = await h
            .control(observer)
            .query.getBlockByHeight(forkId, startHeight)
            .request();
        expect(stored?.hash).to.equal(authored.hash);
        expect((await work()).demand).to.equal(before.demand);
    });

    it("charges a late network copy of a stored block once and releases the merge slot", async () => {
        const f = new QueueIntakeFixture();
        const h = f.h;
        await h.lifecycle.start(2, 1);
        const receiver = h.getPeer(0);
        const work = () =>
            h.execOnHost(
                receiver,
                (sm) => sm.p2pManager.rpcRateLimiter.snapshot().blockWork
            );
        const before = await work();
        const accepted = await h.execOnHost(
            receiver,
            (sm, options) =>
                sm.blockQueueManager.ingestBlockConfirmation(
                    sm.storage.blocks.getLatestBlock(sm.forkId)!
                        .blockConfirmationStruct,
                    options
                ),
            {
                origin: BlockOrigin.NETWORK as const,
                senderAddress: h.getPeer(1).address
            }
        );
        expect(accepted).to.equal(true);
        await waitFor(async () => {
            const current = await work();
            return (
                current.stored.started > before.stored.started &&
                current.active === 0
            );
        });
        const after = await work();
        expect(after.demand - before.demand).to.equal(1);
        expect(after.stored.started - before.stored.started).to.equal(1);
        expect(after.active).to.equal(0);
    });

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
                    const sync = spectate.syncBlockSource;
                    let calls = 0;
                    spectate.syncBlockSource = (...parameters) => {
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
                        spectate.syncBlockSource = sync;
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

    it("a disputed-fork check that fails in the queue executor puts the dequeued blocks back, each under its queue timeout", async () => {
        const f = new QueueIntakeFixture();
        await f.start();
        const observer = f.h.getPeer(0);
        const nextHeight = await f.h
            .control(observer)
            .query.getNextBlockHeight(f.h.activeForkId!)
            .request();
        const { encoded, hash } = await f.encodeFutureBlock(nextHeight);
        // the intake read passes, the next chain read fails
        const observed = await f.h.chainReads.observe(0, "isForkDisputed");
        await f.h.chainReads.failNextChainRead(
            0,
            "isForkDisputed",
            "transport",
            1
        );
        const r = await f.h.execOnHost(
            observer,
            async (sm, args, { ethers }) => {
                const queue = sm.blockQueueManager;
                const schedule = sm.timeoutManager.scheduleTask.bind(
                    sm.timeoutManager
                );
                const scheduled: string[] = [];
                // the executor runs once, by hand, below
                sm.timeoutManager.scheduleTask = (task, delay, name) => {
                    scheduled.push(name ?? "");
                    return name?.startsWith(
                        "BlockQueueManager.tryExecuteFromQueue"
                    )
                        ? schedule(() => undefined, delay, name)
                        : schedule(task, delay, name);
                };
                try {
                    const block = ethers.AbiCoder.defaultAbiCoder().decode(
                        [args.blockType],
                        args.encoded
                    )[0];
                    await queue.ingestBlockConfirmation(block, {
                        origin: args.origin,
                        senderAddress: args.source
                    });
                    const queuedBefore = !!sm.storage.queues.getQueuedEntry(
                        args.hash
                    );
                    const scheduledBefore = scheduled.length;
                    let threw = false;
                    try {
                        await queue.tryExecuteFromQueue();
                    } catch {
                        threw = true;
                    }
                    return {
                        queuedBefore,
                        threw,
                        queuedAfter: !!sm.storage.queues.getQueuedEntry(
                            args.hash
                        ),
                        scheduledAfter: scheduled.slice(scheduledBefore)
                    };
                } finally {
                    sm.timeoutManager.scheduleTask = schedule;
                }
            },
            {
                blockType: BlockConfirmationEthersType,
                encoded,
                hash,
                origin: BlockOrigin.NETWORK as const,
                source: f.h.getPeer(1).address
            }
        );
        const observation = await observed.observation();
        await observed.restore();
        // the intake read passed and the executor's read failed
        expect(observation.chain.reads).to.equal(2);
        expect(observation.chain.failures).to.have.length(1);
        // premise: the block waited in the queue for the executor
        expect(r.queuedBefore).to.equal(true);
        expect(r.threw).to.equal(false);
        expect(r.queuedAfter).to.equal(true);
        expect(
            r.scheduledAfter.filter((name) =>
                name.startsWith("BlockQueueManager.queueTimeout -")
            )
        ).to.have.length(1);
    });

    it("a disputed-fork check that fails in a queue timeout puts the block back and runs the timeout again after the recheck delay", async () => {
        const f = new QueueIntakeFixture();
        await f.start();
        const observer = f.h.getPeer(0);
        const nextHeight = await f.h
            .control(observer)
            .query.getNextBlockHeight(f.h.activeForkId!)
            .request();
        const { encoded, hash } = await f.encodeFutureBlock(nextHeight);
        // the intake read passes, the next chain read fails
        const observed = await f.h.chainReads.observe(0, "isForkDisputed");
        await f.h.chainReads.failNextChainRead(
            0,
            "isForkDisputed",
            "transport",
            1
        );
        const r = await f.h.execOnHost(
            observer,
            async (sm, args, { ethers }) => {
                const queue = sm.blockQueueManager;
                const schedule = sm.timeoutManager.scheduleTask.bind(
                    sm.timeoutManager
                );
                const scheduled: { name: string; delay: number }[] = [];
                let queueTimeout: (() => void | Promise<void>) | undefined;
                let recheckRan!: () => void;
                const recheck = new Promise<void>((resolve) => {
                    recheckRan = resolve;
                });
                // the block's timeout is kept back and run by hand below;
                // the executor stays off so the block waits in the queue
                sm.timeoutManager.scheduleTask = (task, delay, name) => {
                    scheduled.push({ name: name ?? "", delay });
                    if (name?.startsWith("BlockQueueManager.queueTimeout -")) {
                        queueTimeout ??= task;
                        return schedule(() => undefined, delay, name);
                    }
                    if (
                        name?.startsWith(
                            "BlockQueueManager.tryExecuteFromQueue"
                        )
                    )
                        return schedule(() => undefined, delay, name);
                    if (
                        name?.startsWith(
                            "BlockQueueManager.queueTimeout (recheck"
                        )
                    )
                        return schedule(
                            async () => {
                                await task();
                                recheckRan();
                            },
                            delay,
                            name
                        );
                    return schedule(task, delay, name);
                };
                try {
                    const block = ethers.AbiCoder.defaultAbiCoder().decode(
                        [args.blockType],
                        args.encoded
                    )[0];
                    await queue.ingestBlockConfirmation(block, {
                        origin: args.origin,
                        senderAddress: args.source
                    });
                    if (!queueTimeout)
                        throw new Error("the block armed no queue timeout");
                    const scheduledBefore = scheduled.length;
                    let threw = false;
                    try {
                        await queueTimeout();
                    } catch {
                        threw = true;
                    }
                    const queuedAfterFailure =
                        !!sm.storage.queues.getQueuedEntry(args.hash);
                    const rechecks = scheduled
                        .slice(scheduledBefore)
                        .filter(({ name }) =>
                            name.startsWith(
                                "BlockQueueManager.queueTimeout (recheck"
                            )
                        );
                    if (rechecks.length > 0) await recheck;
                    return { threw, queuedAfterFailure, rechecks };
                } finally {
                    sm.timeoutManager.scheduleTask = schedule;
                }
            },
            {
                blockType: BlockConfirmationEthersType,
                encoded,
                hash,
                origin: BlockOrigin.NETWORK as const,
                source: f.h.getPeer(1).address
            }
        );
        const observation = await observed.observation();
        await observed.restore();
        expect(r.threw).to.equal(false);
        expect(r.queuedAfterFailure).to.equal(true);
        expect(r.rechecks.map(({ delay }) => delay)).to.deep.equal([1000]);
        // the intake read passed, the timeout's read failed, and the
        // recheck asked again and passed
        expect(observation.chain.reads).to.equal(3);
        expect(observation.chain.failures).to.have.length(1);
    });

    it("charges one shared attempt for duplicate confirmations and releases it on restore", async () => {
        const result = await runExecutorWithFailingConfirmation("chain", true);
        expect(result).to.include({
            queuedAfter: true,
            attempts: 1,
            starts: 1,
            active: 0
        });
    });

    it("a disputed-fork check that passes in the queue executor and fails in the block's validation puts the dequeued block back under its queue timeout", async () => {
        const r = await runExecutorWithFailingConfirmation("chain");
        // premise: the drain's check passed, and the validation's check failed
        expect(r.dequeued).to.equal(true);
        expect(r.checks).to.equal(2);
        expect(r.threw).to.equal(false);
        expect(r.queuedAfter).to.equal(true);
        expect(
            r.scheduledAfter.filter((name) =>
                name.startsWith("BlockQueueManager.queueTimeout -")
            )
        ).to.have.length(1);
        // no drain at once: it would retry the failed read with no pause
        expect(
            r.scheduledAfter.filter((name) =>
                name.startsWith("BlockQueueManager.tryExecuteFromQueue")
            )
        ).to.have.length(0);
    });

    it("a block confirmation that fails with an error that is no chain read leaves the dequeued block out of the queue and the executor throws", async () => {
        const r = await runExecutorWithFailingConfirmation("other");
        expect(r.dequeued).to.equal(true);
        expect(r.threw).to.equal(true);
        expect(r.queuedAfter).to.equal(false);
        expect(
            r.scheduledAfter.filter((name) =>
                name.startsWith("BlockQueueManager.queueTimeout -")
            )
        ).to.have.length(0);
        // the next height still drains at once
        expect(
            r.scheduledAfter.filter((name) =>
                name.startsWith("BlockQueueManager.tryExecuteFromQueue")
            )
        ).to.have.length(1);
    });

    it("a head read of the block's validation that fails puts the dequeued block back under its queue timeout, and the block is applied when the read answers", async () => {
        const r = await runExecutorWithFailingValidationRead(
            "head",
            "transport"
        );
        expect(r.dequeued).to.equal(true);
        expect(r.afterFailure.threw).to.equal(false);
        expect(r.afterFailure.isQueued).to.equal(true);
        expect(r.afterFailure.queueTimeoutsArmed).to.equal(1);
        expect(r.afterFailure.nextHeight).to.equal(r.startHeight);
        expect(r.isQueuedAfterRetry).to.equal(false);
        expect(r.nextHeightAfterRetry).to.equal(r.startHeight + 1);
    });

    it("a commitment read of the block's validation that fails puts the dequeued block back under its queue timeout, and the block is applied when the read answers", async () => {
        const r = await runExecutorWithFailingValidationRead(
            "getBlockCallDataCommitment",
            "transport"
        );
        // the first read was refused at the transport; the retry answered
        expect(r.observation!.chain.failureCodes).to.deep.equal([
            "ECONNREFUSED"
        ]);
        expect(r.observation!.chain.reads).to.equal(2);
        expect(r.dequeued).to.equal(true);
        expect(r.afterFailure.threw).to.equal(false);
        expect(r.afterFailure.isQueued).to.equal(true);
        expect(r.afterFailure.queueTimeoutsArmed).to.equal(1);
        expect(r.afterFailure.nextHeight).to.equal(r.startHeight);
        expect(r.isQueuedAfterRetry).to.equal(false);
        expect(r.nextHeightAfterRetry).to.equal(r.startHeight + 1);
    });

    it("a timestamp check of the block's validation that fails puts the dequeued block back under its queue timeout, and the block is applied when the read answers", async () => {
        const r = await runExecutorWithFailingValidationRead(
            "hasInvalidTimestamp",
            "transport"
        );
        // the first read was refused at the transport; the retry answered
        expect(r.observation!.chain.failureCodes).to.deep.equal([
            "ECONNREFUSED"
        ]);
        expect(r.observation!.chain.reads).to.equal(2);
        expect(r.dequeued).to.equal(true);
        expect(r.afterFailure.threw).to.equal(false);
        expect(r.afterFailure.isQueued).to.equal(true);
        expect(r.afterFailure.queueTimeoutsArmed).to.equal(1);
        expect(r.afterFailure.nextHeight).to.equal(r.startHeight);
        expect(r.isQueuedAfterRetry).to.equal(false);
        expect(r.nextHeightAfterRetry).to.equal(r.startHeight + 1);
    });

    it("a calldata recovery read of the block's validation that fails puts the dequeued block back under its queue timeout, and the block is applied when the read answers", async () => {
        const r = await runExecutorWithFailingValidationRead(
            "recovery",
            "transport"
        );
        // the validation's read passed, the recovery's was refused at the transport, then both answered
        expect(r.observation!.chain.failureCodes).to.deep.equal([
            "ECONNREFUSED"
        ]);
        expect(r.observation!.chain.reads).to.equal(4);
        expect(r.dequeued).to.equal(true);
        expect(r.afterFailure.threw).to.equal(false);
        expect(r.afterFailure.isQueued).to.equal(true);
        expect(r.afterFailure.queueTimeoutsArmed).to.equal(1);
        expect(r.afterFailure.nextHeight).to.equal(r.startHeight);
        expect(r.isQueuedAfterRetry).to.equal(false);
        expect(r.nextHeightAfterRetry).to.equal(r.startHeight + 1);
    });

    it("an author check whose chain read of the participants fails throws a chain read failure, and answers when the read does", async () => {
        const r = await runAuthorCheckWithFailingChainRead("transport");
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

    it("an inbound message block check of the block's validation whose chain read fails puts the dequeued block back under its queue timeout, and the block is judged when the read answers", async () => {
        const r = await runExecutorWithFailingValidationRead(
            "isUncommittedInboundMessageBlock",
            "transport"
        );
        expect(r.observation!.chain.failureCodes).to.deep.equal([
            "ECONNREFUSED"
        ]);
        expect(r.observation!.chain.reads).to.equal(2);
        expect(r.dequeued).to.equal(true);
        expect(r.afterFailure.threw).to.equal(false);
        expect(r.afterFailure.isQueued).to.equal(true);
        expect(r.afterFailure.queueTimeoutsArmed).to.equal(1);
        expect(r.afterFailure.nextHeight).to.equal(r.startHeight);
        // the chain never committed the inbound block: the answered check rejects the block, it is not applied
        expect(r.isQueuedAfterRetry).to.equal(false);
        expect(r.nextHeightAfterRetry).to.equal(r.startHeight);
    });

    it("a timestamp check of the block's validation that reverts is an answer: the dequeued block stays out of the queue and the executor throws", async () => {
        const r = await runExecutorWithFailingValidationRead(
            "hasInvalidTimestamp",
            "revert"
        );
        expect(r.observation!.chain.failureCodes).to.deep.equal([
            "CALL_EXCEPTION"
        ]);
        expect(r.dequeued).to.equal(true);
        expect(r.afterFailure.threw).to.equal(true);
        expect(r.afterFailure.isQueued).to.equal(false);
        expect(r.afterFailure.queueTimeoutsArmed).to.equal(0);
        expect(r.nextHeightAfterRetry).to.equal(r.startHeight);
    });

    it("a stale-fork check that fails in a queue timeout after the disputed-fork check passed puts the block back and runs the timeout again after the recheck delay", async () => {
        const f = new QueueIntakeFixture();
        await f.start();
        const observer = f.h.getPeer(0);
        const otherForkId = id("a fork the observer is not on");
        const encoded = await factory.buildAndEncodeBlock(
            f.h.getPeer(1).signer,
            {
                header: {
                    channelId: f.h.channelId,
                    forkId: otherForkId,
                    transactionCnt: 0,
                    participant: f.h.getPeer(1).address
                }
            }
        );
        const hash = Block.fromBlockConfirmation(
            Codec.decode(encoded, Type.BlockConfirmation)
        ).hash;
        const r = await f.h.execOnHost(
            observer,
            async (sm, args, { ethers }) => {
                const queue = sm.blockQueueManager;
                const validation = sm.validationService;
                const isKnownStaleFork =
                    validation.isKnownStaleFork.bind(validation);
                const schedule = sm.timeoutManager.scheduleTask.bind(
                    sm.timeoutManager
                );
                const scheduled: { name: string; delay: number }[] = [];
                let queueTimeout: (() => void | Promise<void>) | undefined;
                let recheckRan!: () => void;
                const recheck = new Promise<void>((resolve) => {
                    recheckRan = resolve;
                });
                // the block's timeout is kept back and run by hand below
                sm.timeoutManager.scheduleTask = (task, delay, name) => {
                    scheduled.push({ name: name ?? "", delay });
                    if (name?.startsWith("BlockQueueManager.queueTimeout -")) {
                        queueTimeout ??= task;
                        return schedule(() => undefined, delay, name);
                    }
                    if (
                        name?.startsWith(
                            "BlockQueueManager.tryExecuteFromQueue"
                        )
                    )
                        return schedule(() => undefined, delay, name);
                    if (
                        name?.startsWith(
                            "BlockQueueManager.queueTimeout (recheck"
                        )
                    )
                        return schedule(
                            async () => {
                                await task();
                                recheckRan();
                            },
                            delay,
                            name
                        );
                    return schedule(task, delay, name);
                };
                let checks = 0;
                try {
                    const block = ethers.AbiCoder.defaultAbiCoder().decode(
                        [args.blockType],
                        args.encoded
                    )[0];
                    await queue.ingestBlockConfirmation(block, {
                        origin: args.origin,
                        senderAddress: args.source
                    });
                    validation.isKnownStaleFork = async (...parameters) => {
                        checks += 1;
                        if (checks === 1) throw new Error("chain read failed");
                        return await isKnownStaleFork(...parameters);
                    };
                    if (!queueTimeout)
                        throw new Error("the block armed no queue timeout");
                    const scheduledBefore = scheduled.length;
                    let threw = false;
                    try {
                        await queueTimeout();
                    } catch {
                        threw = true;
                    }
                    const queuedAfterFailure =
                        !!sm.storage.queues.getQueuedEntry(args.hash);
                    const rechecks = scheduled
                        .slice(scheduledBefore)
                        .filter(({ name }) =>
                            name.startsWith(
                                "BlockQueueManager.queueTimeout (recheck"
                            )
                        );
                    if (rechecks.length > 0) await recheck;
                    return { threw, queuedAfterFailure, rechecks, checks };
                } finally {
                    validation.isKnownStaleFork = isKnownStaleFork;
                    sm.timeoutManager.scheduleTask = schedule;
                }
            },
            {
                blockType: BlockConfirmationEthersType,
                encoded,
                hash,
                origin: BlockOrigin.NETWORK as const,
                source: f.h.getPeer(1).address
            }
        );
        expect(r.threw).to.equal(false);
        expect(r.queuedAfterFailure).to.equal(true);
        expect(r.rechecks.map(({ delay }) => delay)).to.deep.equal([1000]);
        // the recheck asked again, and the check passed this time
        expect(r.checks).to.equal(2);
    });

    it("a drain that dequeues a stored copy still drains the queued next block", async () => {
        await assertStoredTipCopyDrainsNextBlock(
            MathTestSession.getHarness(),
            "ingested"
        );
    });

    it("a junk supplier answering a source probe through a window the chain has not reduced is asked again once the chain reduces it, then excluded", async () => {
        const f = new QueueIntakeFixture();
        await f.start();
        const probe = await probeJunkSourceAcrossUnreducedWindow(f);
        // premise: the probe waited while the window was unreduced
        expect(probe.reducedBeforeRelease).to.equal(ZeroHash);
        await waitFor(probe.supplierBlacklisted);
        expect(await probe.supplierRequests()).to.equal(2);
    });

    it("evidence posted into the window while a source probe waits extends the kill period and changes nothing: the supplier is asked again after the reduction, then excluded", async () => {
        const f = new QueueIntakeFixture();
        await f.start();
        const probe = await probeJunkSourceAcrossUnreducedWindow(
            f,
            async () => {
                await f.h.tamper.postTamperedDispute(0, () => {}, {
                    markMalicious: false
                });
                await f.h.assert.dispute.committedWait({
                    expectedCount: 2,
                    peersIndices: [0, 1]
                });
            }
        );
        // premise: the later evidence moved the kill period's end
        expect(probe.killPeriodEndAfter).to.be.greaterThan(
            probe.killPeriodEndBefore
        );
        expect(probe.reducedBeforeRelease).to.equal(ZeroHash);
        await waitFor(probe.supplierBlacklisted);
        expect(await probe.supplierRequests()).to.equal(2);
    });

    it("disposing the runtime while a source probe waits for the chain's reduction ends the wait: disposal resolves and the supplier is not asked again", async () => {
        const f = new QueueIntakeFixture();
        await f.start();
        let disposed = false;
        const probe = await probeJunkSourceAcrossUnreducedWindow(
            f,
            async () => {
                // well after the first answer the probe is waiting; the
                // disposal ends the wait through the spectate service's
                // abort controller, and the supplier is not asked again
                await waitFor(
                    async () =>
                        (await f.h.query.killPeriod(f.h.activeForkId!))
                            .isExpired,
                    f.h.event.protocolEventTimeoutMs() * 2
                );
                await f.h.getPeer(0).p2pInstance.dispose();
                disposed = true;
            }
        );
        expect(disposed).to.equal(true);
        expect(await probe.supplierRequests()).to.equal(1);
    });

    it("an absent sender's gossip whose sync meets a window the chain has not reduced stays pending through the kill period, then the sender is asked again after the reduction and blacklisted", async () => {
        const { whileUnreduced, afterReduction } =
            await stageAbsentGossipAcrossUnreducedWindow();
        // premise: the kill period ended with the window unreduced
        expect(whileUnreduced).to.deep.equal({
            reducedForkId: ZeroHash,
            completedIntakes: 0,
            completedSyncs: 0,
            outsiderRequests: 1,
            outsiderBlacklisted: false,
            eligibility: SourceEligibility.ABSENT
        });
        expect(afterReduction).to.deep.equal({
            completedIntakes: 1,
            completedSyncs: 1,
            outsiderRequests: 2,
            outsiderBlacklisted: true,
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

    it("an explicit validation strategy stays outside the queued storage clone boundary", async () => {
        const result = await receiveWithExplicitStrategy(false);
        expect(result.accepted).to.equal(true);
        expect(result.queued).not.to.equal(null);
    });
    it("an explicit validation strategy stays outside the stored-copy storage clone boundary", async () => {
        const result = await receiveWithExplicitStrategy(true);
        expect(result.accepted).to.equal(true);
        expect(result.storedHeight).to.equal(1);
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

    it("wrong channel is rejected before sender refresh or retention", async () => {
        const f = new QueueIntakeFixture();
        await f.start({ wrongChannel: true });
        try {
            expect(await f.receive(f.strangers[0])).to.equal(false);
            expect(await f.retention()).to.equal(null);
            expect((await f.observation()).chainReads).to.equal(0);
        } finally {
            await f.close();
        }
    });

    it("forged author is rejected before sender refresh or retention", async () => {
        const f = new QueueIntakeFixture();
        await f.start({ forgedAuthor: true });
        try {
            expect(await f.receive(f.strangers[0])).to.equal(false);
            expect(await f.retention()).to.equal(null);
            expect((await f.observation()).chainReads).to.equal(0);
        } finally {
            await f.close();
        }
    });

    it("a failed unknown copy preserves the existing honest contribution", async () => {
        const f = new QueueIntakeFixture();
        await f.start({ failMembership: true });
        try {
            await f.receive();
            const before = await f.retention();
            await f.receive(f.strangers[0]);
            expect(await f.retention()).to.deep.equal(before);
            expect((await f.observation()).syncRequests).to.equal(0);
        } finally {
            await f.close();
        }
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

    it("an absent sender still in its own initial sync answers the intake sync that it is still syncing: one counted close, no blacklist and no queued block", async () => {
        await assertSyncingAbsentSenderTakesOneStrike();
    });

    it("a queued block's source still in its own initial sync answers the expiry probe that it is still syncing: one counted close and no blacklist", async () => {
        const h = MathTestSession.getHarness();
        const probed = await probeSyncingQueuedSource(h);
        expect(probed).to.deep.equal({
            wasQueued: true,
            strikesBefore: 0,
            strikesAfter: 1,
            isBlacklisted: false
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
                        height: 2,
                        authentic: true,
                        previousBlockHash: id("not the head") as Hash
                    });
                await waitFor(
                    async () =>
                        (await h
                            .control(observer)
                            .query.getBlockCalldataTimestamp(
                                forkId,
                                2,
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
                                `timeoutParticipantAfterPostedBlockRejected - fork ${forkId} - block 2 - participant ${writer.address}`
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
                                `timeoutParticipantAfterPostedBlockRejected - fork ${forkId} - block 3 - participant ${author.address}`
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
            // premise - height 1 is free below the next height
            expect(prunedHeights).to.deep.equal([0, 1]);
            expect(
                await control.query.getNextBlockHeight(forkId).request()
            ).to.equal(3);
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
                ).to.equal(3);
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
            // a participant's block at the pruned height; its link cannot be
            // judged without the history the proof skipped
            const encoded = await factory.buildAndEncodeBlock(observer.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: 1,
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
                    .query.getBlockHashAt(forkId, 1)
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
                        beforeSync: { queued: true, nextHeight: 0 },
                        syncAccepted: true,
                        queued: true,
                        heldTimeouts: 1,
                        nextHeight: 3,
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
                        await control.query.getBlockHashAt(forkId, 1).request()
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
                        beforeSync: { queued: true, nextHeight: 0 },
                        syncAccepted: true,
                        queued: true,
                        heldTimeouts: 1,
                        nextHeight: 3,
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
                            .query.getBlockHashAt(forkId, 1)
                            .request()
                    ).to.equal(null);
                }
            );
        });

        it("dispute replay at a free height below the next height → not past: validation reaches the linkage guard", async function () {
            const h = MathTestSession.getHarness();
            const { observer, forkId } = await stagePrunedObserver(h, {
                stripStoredHead: false
            });
            const encoded = await factory.buildAndEncodeBlock(observer.signer, {
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: 1,
                    participant: observer.address as Address
                },
                previousBlockHash: factory.hash()
            });

            const r = await h
                .control(observer)
                .validation.runBlockIngest(encoded, { strategy: "dispute" })
                .request();

            // the linkage hook throws on this strategy (a replayed block is
            // always linked), so reaching it proves the entry was not settled
            // as past
            expect(r.threw).to.match(
                /blockIsNotLinkedAndIsNotFirstBlock should not be called/
            );
        });
    });
});
