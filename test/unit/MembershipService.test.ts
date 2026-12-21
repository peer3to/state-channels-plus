import { fundForGas, hash as randomHash, randomAddress } from "../factory";
import { SourceEligibility } from "@/stateManager/membership/MembershipService";
import { Status } from "@/types";
import { sleep } from "@/utils";
import {
    checkForceJoinOnLatestBlock,
    readTrackedJoin,
    runForceJoinBlockBound,
    waitForJoinChecks
} from "@test/fixtures/ForceJoinCountingStaging";
import {
    runFailedWindowReadWithForceJoinDeadlineArmed,
    runForceJoinChecksAroundAGoodRead,
    runForceJoinRecheckAfterFailedWindowRead
} from "@test/fixtures/ForceJoinReadFailureStaging";
import {
    runJoinCheckWithFailingRead,
    runUnlistedJoinCheckWithFailingRead
} from "@test/fixtures/JoinCheckReadFailureStaging";
import { runJoinCheckWithLostEvent } from "@test/fixtures/JoinLostEventStaging";
import {
    readSignerMembershipLookups,
    recordPendingJoinerChainCalls,
    refreshAppliedAfterLiveSnapshot,
    refreshWithFailedRecoveredInboundBlock,
    relayAfterEligibilityReset,
    stageObservedPendingJoin,
    stagePendingJoinHandledByJoiner,
    stagePendingJoinMissedByJoinerHandler
} from "@test/fixtures/PendingJoinEligibilityStaging";
import {
    lookUpAfterConsumedPinDiscarded,
    lookUpAfterPinDiscarded,
    lookUpConcurrentlyAfterPinDiscarded,
    lookUpWhenWatermarkReadFails,
    lookUpWhileHeadReadFails,
    lookUpWhilePinnedReadReverts,
    lookUpWhileRunHandlerFails,
    lookUpWithReadablePin,
    lookUpWithRecoverableRun,
    lookUpWithUnrecoverableRun
} from "@test/fixtures/PinnedPendingSetExitStaging";
import {
    assertSlashAdmission,
    assertSlashRefreshFailure,
    refreshWithFailedRecoveredSlash
} from "@test/fixtures/QueueSlashFixture";
import {
    concurrentUnknownEligibility,
    missingInboundEligibility,
    eligibilityAppearsDuringRefresh,
    observeSourceEligibility,
    observeSlashDuringRefresh,
    publishChainSnapshotEligibility
} from "@test/fixtures/SourceEligibilityFixture";
import { TargetedChannelJoinFixture } from "@test/fixtures/TargetedChannelJoinFixture";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

// membership is driven through the real signer entry points
// (p2pSigner.joinChannel / topUpBalance) and through a real leave.

describe("Unit: MembershipService", function () {
    it("an authoritative slash survives failed slash log recovery and repeated lookups", async () => {
        await assertSlashRefreshFailure();
    });
    it("unavailable inbound recovery leaves cached membership unchanged and does not blacklist the source", async () => {
        const observed = await missingInboundEligibility();
        expect(observed.before).to.deep.equal([
            SourceEligibility.ELIGIBLE,
            SourceEligibility.ELIGIBLE,
            SourceEligibility.ABSENT
        ]);
        expect(observed.after).to.deep.equal(observed.before);
        expect(observed.result).to.equal(SourceEligibility.ABSENT);
        expect(observed.reads.chainReads).to.equal(1);
        expect(observed.blacklisted).to.equal(false);
    });

    it("the storage-clear event clears chain and off-chain eligibility and keeps a known slash", async () => {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 0);
        const local = ethers.Wallet.createRandom().address;
        const slashed = ethers.Wallet.createRandom().address;
        const result = await h.execOnHost(
            h.getPeer(0),
            async (sm, args) => {
                sm.membershipService.publishOffChainEligibility([args.local]);
                sm.membershipService.observeOnChainSlash(args.slashed);
                const sources = [args.chain, args.local, args.slashed];
                const before = sources.map((source) =>
                    sm.membershipService.getCachedSourceEligibility(source)
                );
                const { blockNumber, value: snapshot } =
                    await sm.eventSyncService.readAtHead((blockTag) =>
                        sm.stateChannelManagerContract.getStateSnapshot(
                            sm.channelId,
                            { blockTag }
                        )
                    );
                // what the chain emits: the first block below the kept head,
                // applied as its block's last log (END_OF_BLOCK_LOG_INDEX)
                const head = sm.storage.inboundMessages.getMessageBlock(
                    snapshot.snapshotData.latestInboundMessageBlockHash
                );
                await sm.eventHandler.onChannelStorageCleared(
                    sm.channelId,
                    head!.previousBlockHash,
                    { blockNumber, logIndex: Number.MAX_SAFE_INTEGER }
                );
                return {
                    before,
                    after: sources.map((source) =>
                        sm.membershipService.getCachedSourceEligibility(source)
                    )
                };
            },
            { chain: h.getPeer(1).address, local, slashed }
        );
        expect(result.before).to.deep.equal([
            SourceEligibility.ELIGIBLE,
            SourceEligibility.ELIGIBLE,
            SourceEligibility.SLASHED
        ]);
        expect(result.after).to.deep.equal([
            SourceEligibility.ABSENT,
            SourceEligibility.ABSENT,
            SourceEligibility.SLASHED
        ]);
    });

    it("an unopened channel refresh has no eligible source", async () => {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 0);
        // a runtime owns one channel: a fresh one selects the unopened channel
        const fresh = h.getPeer(
            (await new TargetedChannelJoinFixture(h).addFreshPeer()).index
        );
        const result = await h.execOnHost(
            fresh,
            async (sm, args) => {
                await sm.setChannelId(args.channelId);
                const ready =
                    await sm.membershipService.refreshOnChainEligibility();
                return {
                    ready,
                    source: sm.membershipService.getCachedSourceEligibility(
                        args.source
                    )
                };
            },
            { channelId: randomHash(), source: h.getPeer(1).address }
        );
        expect(result.ready).to.equal(true);
        expect(result.source).to.equal(SourceEligibility.ABSENT);
    });
    it("a slash observed during a held refresh cannot be undone by its older result", async () => {
        const observed = await observeSlashDuringRefresh();
        expect(observed.result).to.equal(true);
        expect(observed.reads).to.equal(1);
        expect(observed.state).to.equal(SourceEligibility.SLASHED);
    });
    it("a committed off-chain addition during refresh is eligible when the chain result misses it", async () => {
        const observed = await eligibilityAppearsDuringRefresh();
        expect(observed.result).to.equal(SourceEligibility.ELIGIBLE);
        expect(observed.beforeRelease).to.equal(SourceEligibility.ELIGIBLE);
        expect(observed.after).to.equal(SourceEligibility.ELIGIBLE);
    });
    it("an unseen slash does not force a read on an existing positive cache hit", async () => {
        await assertSlashAdmission("unseen");
    });

    it("current membership is an O(1) cached hit with no chain or VM reads", async () => {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 0);
        const observed = await observeSourceEligibility(
            h,
            h.getPeer(1).address,
            { refresh: true }
        );
        expect(observed.result).to.equal(SourceEligibility.ELIGIBLE);
        expect(observed.reads.chainReads).to.equal(0);
        expect(observed.reads.localMembershipReads).to.equal(0);
    });

    it("equivalent address casing uses the same cached identity", async () => {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 0);
        const observed = await observeSourceEligibility(
            h,
            h.getPeer(1).address,
            { refresh: true, lowercase: true }
        );
        expect(observed.result).to.equal(SourceEligibility.ELIGIBLE);
        expect(observed.reads.chainReads).to.equal(0);
    });

    it("an unknown source refreshes once and remains absent", async () => {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 0);
        const observed = await observeSourceEligibility(
            h,
            ethers.Wallet.createRandom().address,
            { refresh: true }
        );
        expect(observed.result).to.equal(SourceEligibility.ABSENT);
        expect(observed.reads.chainReads).to.equal(1);
        // The replayed snapshot lists this signer, so its event processing
        // reads no local participation.
        expect(observed.reads.localMembershipReads).to.equal(0);
    });

    it("concurrent cache misses share one refresh and decide from chain membership", async () => {
        const observed = await concurrentUnknownEligibility();
        expect(observed.results).to.deep.equal([
            SourceEligibility.ABSENT,
            SourceEligibility.ABSENT
        ]);
        expect(observed.beforeRelease.chainReads).to.equal(1);
        expect(observed.afterRelease.chainReads).to.equal(1);
    });

    it("reset removes both cached sets until a verified chain refresh", async () => {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 0);
        const observed = await observeSourceEligibility(
            h,
            h.getPeer(1).address,
            { reset: true, refresh: true }
        );
        expect(observed.before).to.equal(SourceEligibility.ABSENT);
        expect(observed.after).to.equal(SourceEligibility.ELIGIBLE);
        expect(observed.reads.chainReads).to.equal(1);
    });

    it("a refresh read before a live snapshot update does not overwrite that newer snapshot in membership", async () => {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 0);
        await h.transition.advanceState({
            count: 2,
            waitForFinalization: true
        });
        const observed = await refreshAppliedAfterLiveSnapshot(h);
        expect(observed.refreshed).to.equal(true);
        expect(observed.membership.isPublishedSnapshotOnChain).to.equal(true);
    });

    it("a pending joiner's refresh makes its pinned multicall chain call and one pending-set chain read", async () => {
        const h = TestSession.getHarness();
        const joiner = h.getPeer((await stageObservedPendingJoin(h)).index);
        const observed = await recordPendingJoinerChainCalls(
            h,
            joiner,
            "refresh"
        );
        expect(observed.status).to.equal(Status.PENDING_PARTICIPANT);
        expect(observed.result).to.equal(true);
        // a join check can still add its own pinned pending lookup in front
        expect(observed.calls.slice(-6)).to.deep.equal([
            "multicall",
            "multicall:getOnChainSlashedParticipants",
            "multicall:getStateSnapshot",
            "multicall:getChannelBalance",
            // the refresh's snapshot event confirms the snapshot at its block
            "getStateSnapshot",
            "getPendingParticipants"
        ]);
    });

    it("a joiner whose JOIN log was dropped recovers it through the chain membership sync, which pins the pending set at the read block before the handlers run", async () => {
        const h = TestSession.getHarness();
        const { joiner } = await stagePendingJoinMissedByJoinerHandler(h);
        const stub = h.control(joiner).stub;
        await stub.stubRecordPendingSetPinAtEvents().request();
        try {
            const r = await h.execOnHost(joiner, async (sm) => {
                const membership = sm.membershipService;
                const pinBefore = Reflect.get(
                    membership,
                    "lastPendingSetChangeBlock"
                );
                const pinned =
                    await sm.eventSyncService.readPinnedChainMembership(
                        sm.channelId
                    );
                const synchronized =
                    await sm.eventSyncService.synchronizeChainMembership(
                        sm.channelId,
                        pinned
                    );
                return {
                    pinBefore,
                    blockNumber: pinned.blockNumber,
                    synchronized,
                    pinAfter: Reflect.get(
                        membership,
                        "lastPendingSetChangeBlock"
                    )
                };
            });
            expect(r.synchronized).to.equal(true);
            expect(
                r.pinBefore,
                "premise: the JOIN was not handled"
            ).to.not.equal(r.blockNumber);
            expect(r.pinAfter).to.equal(r.blockNumber);
            // the replayed JOIN's event ran at the new pin, and its join check
            // finds the joiner pending
            await waitFor(async () =>
                (await stub.getPendingSetPinAtEvents().request()).every(
                    (entry) => entry.isPending !== null
                )
            );
            const events = await stub.getPendingSetPinAtEvents().request();
            expect(events[0]).to.deep.equal({
                event: "onInboundMessagesProcessed",
                eventBlock: null,
                pinBlock: r.blockNumber,
                isPending: true
            });
        } finally {
            await stub.restorePendingSetPinRecording().request();
        }
    });

    it("a chain membership sync that replays inbound blocks the joiner holds pins the pending set at the read block before their events run", async () => {
        const h = TestSession.getHarness();
        const joiner = await stagePendingJoinHandledByJoiner(h);
        // a later block, so the read block is above the JOIN's
        await h.rpcStub.mineTransferBlock();
        const stub = h.control(joiner).stub;
        await stub.stubRecordPendingSetPinAtEvents().request();
        try {
            const r = await h.execOnHost(joiner, async (sm) => {
                const pinned =
                    await sm.eventSyncService.readPinnedChainMembership(
                        sm.channelId
                    );
                const synchronized =
                    await sm.eventSyncService.synchronizeChainMembership(
                        sm.channelId,
                        pinned
                    );
                return {
                    blockNumber: pinned.blockNumber,
                    synchronized,
                    pinBefore: Reflect.get(
                        sm.membershipService,
                        "lastPendingSetChangeBlock"
                    )
                };
            });
            expect(r.synchronized).to.equal(true);
            const events = await stub.getPendingSetPinAtEvents().request();
            // the replayed inbound block's event ran at the read block's pin
            expect(
                events.find(
                    (entry) => entry.event === "onInboundMessagesProcessed"
                )?.pinBlock
            ).to.equal(r.blockNumber);
        } finally {
            await stub.restorePendingSetPinRecording().request();
        }
    });

    it("a chain membership sync whose inbound run is unavailable leaves the pending-set pin where it was", async () => {
        const observed = await missingInboundEligibility(true);
        expect(observed.synchronized).to.equal(false);
        expect(observed.pinAfter).to.equal(observed.pinBefore);
    });

    it("a joiner that handles its JOIN's inbound event has the pin at that event's block when the event runs", async () => {
        const h = TestSession.getHarness();
        const joiner = await stageObservedPendingJoin(
            h,
            0,
            async (peer) =>
                await h
                    .control(peer)
                    .stub.stubRecordPendingSetPinAtEvents()
                    .request()
        );
        const stub = h.control(h.getPeer(joiner.index)).stub;
        try {
            const [inboundLog] = (
                await h.channelManager.queryFilter(
                    h.channelManager.filters.InboundMessagesProcessed(
                        h.channelId
                    )
                )
            ).slice(-1);
            await waitFor(async () =>
                (await stub.getPendingSetPinAtEvents().request()).some(
                    (entry) => entry.event === "onInboundMessagesProcessed"
                )
            );
            const events = await stub.getPendingSetPinAtEvents().request();
            expect(
                events.find(
                    (entry) => entry.event === "onInboundMessagesProcessed"
                )?.pinBlock
            ).to.equal(inboundLog.blockNumber);
        } finally {
            await stub.restorePendingSetPinRecording().request();
        }
    });

    it("a joiner that handles a snapshot update has the pin at that update's block when the event runs", async () => {
        const h = TestSession.getHarness();
        const joiner = await stagePendingJoinHandledByJoiner(h);
        const stub = h.control(joiner).stub;
        await stub.stubRecordPendingSetPinAtEvents().request();
        try {
            await h.transition.advanceState({
                count: 2,
                waitForFinalization: true
            });
            expect(
                await h.transition.postSnapshotWait(),
                "the snapshot post must land"
            ).to.not.equal(undefined);
            const [snapshotLog] = (
                await h.channelManager.queryFilter(
                    h.channelManager.filters.StateSnapshotUpdated(h.channelId)
                )
            ).slice(-1);
            await waitFor(async () =>
                (await stub.getPendingSetPinAtEvents().request()).some(
                    (entry) => entry.eventBlock === snapshotLog.blockNumber
                )
            );
            const events = await stub.getPendingSetPinAtEvents().request();
            expect(
                events.find(
                    (entry) => entry.eventBlock === snapshotLog.blockNumber
                )?.pinBlock
            ).to.equal(snapshotLog.blockNumber);
        } finally {
            await stub.restorePendingSetPinRecording().request();
        }
    });

    it("a pending joiner that handled its JOIN's inbound event reads the pending set from the chain when it applies a snapshot", async () => {
        const h = TestSession.getHarness();
        const joiner = await stagePendingJoinHandledByJoiner(h);
        // the departure check reaches its pending lookup: the joiner is in
        // neither the snapshot nor its local state
        expect(await readSignerMembershipLookups(h, joiner)).to.deep.include({
            isInLocalState: false,
            isPendingAtLastInbound: true
        });
        const observed = await recordPendingJoinerChainCalls(
            h,
            joiner,
            "onChainSnapshot"
        );
        expect(observed.status).to.equal(Status.PENDING_PARTICIPANT);
        expect(observed.calls).to.deep.equal([
            "getStateSnapshot",
            // the snapshot event's confirmation at its block
            "getStateSnapshot",
            "getPendingParticipants"
        ]);
    });

    it("a pending joiner that has not handled its JOIN's inbound event reads the pending set from the chain once", async () => {
        const h = TestSession.getHarness();
        const staged = await stagePendingJoinMissedByJoinerHandler(h);
        expect(staged.isOwnJoinObserved).to.equal(false);
        expect(
            await readSignerMembershipLookups(h, staged.joiner)
        ).to.deep.include({
            isInLocalState: false,
            isListedPendingOnChain: true
        });
        const observed = await recordPendingJoinerChainCalls(
            h,
            staged.joiner,
            "onChainSnapshot"
        );
        expect(observed.status).to.equal(Status.PENDING_PARTICIPANT);
        expect(observed.calls).to.deep.equal([
            "getStateSnapshot",
            // the snapshot event's confirmation at its block
            "getStateSnapshot",
            "getPendingParticipants"
        ]);
    });

    it("the pending lookup follows the last handled inbound block: before the JOIN's block it lists nothing, at it the JOIN, and an older event handled later does not move it back", async () => {
        const h = TestSession.getHarness();
        const { joiner } = await stagePendingJoinMissedByJoinerHandler(h);
        const [joinLog] = (
            await h.channelManager.queryFilter(
                h.channelManager.filters.InboundMessagesProcessed(h.channelId)
            )
        ).slice(-1);
        const lookups = await h.execOnHost(
            joiner,
            async (sm, args) => {
                const membership = sm.membershipService;
                membership.observePendingSetChangedAt(args.joinBlock - 1);
                const beforeJoin =
                    await membership.isSignerPendingAtLastPendingSetChange();
                membership.observePendingSetChangedAt(args.joinBlock);
                const atJoin =
                    await membership.isSignerPendingAtLastPendingSetChange();
                membership.observePendingSetChangedAt(args.joinBlock - 1);
                const afterOlderEvent =
                    await membership.isSignerPendingAtLastPendingSetChange();
                return { beforeJoin, atJoin, afterOlderEvent };
            },
            { joinBlock: joinLog.blockNumber }
        );
        expect(lookups).to.deep.equal({
            beforeJoin: false,
            atJoin: true,
            afterOlderEvent: true
        });
    });

    it("a pinned pending-set read that no step answers is not observed: the lookup resolves undefined and warns, and the join check does not reject", async () => {
        const h = TestSession.getHarness();
        const { joiner } = await stagePendingJoinMissedByJoinerHandler(h);
        const [joinLog] = (
            await h.channelManager.queryFilter(
                h.channelManager.filters.InboundMessagesProcessed(h.channelId)
            )
        ).slice(-1);
        // the synchronization of the failed pinned read gets no answer either
        await h
            .control(joiner)
            .chainReads.failMembershipReads(
                "headBlock",
                Number.MAX_SAFE_INTEGER
            )
            .request();
        const stub = h.control(joiner).stub;
        await stub
            .stubFailChainReads(
                "getPendingParticipants",
                Number.MAX_SAFE_INTEGER,
                { pinnedOnly: true }
            )
            .request();
        await stub.stubRecordMembershipWarnings().request();
        const isReadFailed = await h.execOnHost(
            joiner,
            async (sm, args) => {
                const membership = sm.membershipService;
                membership.observePendingSetChangedAt(args.joinBlock);
                const isPending =
                    await membership.isSignerPendingAtLastPendingSetChange();
                // the join check runs the same lookup and must not reject
                const service = sm.channelJoinService;
                const checkJoin = Reflect.get(service, "checkJoin");
                await Reflect.apply(checkJoin, service, []);
                return isPending === undefined;
            },
            { joinBlock: joinLog.blockNumber }
        );
        const observed = {
            isReadFailed,
            warnedByLookup: await stub.getMembershipWarningCount().request()
        };
        expect(observed).to.deep.equal({
            isReadFailed: true,
            warnedByLookup: 1
        });
    });

    it("a join check past the authorization deadline whose pinned read failed and whose synchronization got no answer arms a recheck, and the next check observes the join", async () => {
        const h = TestSession.getHarness();
        const { joiner } = await stagePendingJoinMissedByJoinerHandler(h);
        const [joinLog] = (
            await h.channelManager.queryFilter(
                h.channelManager.filters.InboundMessagesProcessed(h.channelId)
            )
        ).slice(-1);
        // the synchronization of the failed pinned read gets no answer either
        await h
            .control(joiner)
            .chainReads.failMembershipReads(
                "headBlock",
                Number.MAX_SAFE_INTEGER
            )
            .request();
        await h
            .control(joiner)
            .stub.stubFailChainReads("getPendingParticipants", 1, {
                pinnedOnly: true
            })
            .request();
        const armed = await h.execOnHost(
            joiner,
            async (sm, args) => {
                const membership = sm.membershipService;
                const service = sm.channelJoinService;
                const tracked = sm.storage.forceJoin.getJoin();
                if (!tracked) throw new Error("Expected a tracked join");
                // the authorization deadline passed on chain and by the clock
                sm.storage.forceJoin.startJoin(
                    tracked.submissionHeight,
                    (await sm.stateChannelManagerContract.runner!.provider!.getBlock(
                        "latest"
                    ))!.timestamp - 10
                );
                membership.observePendingSetChangedAt(args.joinBlock);
                const checkJoin = Reflect.get(service, "checkJoin");
                await Reflect.apply(checkJoin, service, []);
                return {
                    isRecheckArmed: Reflect.get(service, "timer") !== undefined,
                    isCounting:
                        sm.storage.forceJoin.getJoin()?.countingStartsAt !==
                        undefined
                };
            },
            { joinBlock: joinLog.blockNumber }
        );
        expect(armed).to.deep.equal({
            isRecheckArmed: true,
            isCounting: false
        });
        await waitFor(
            async () =>
                (await readTrackedJoin(h, joiner))?.countingStartsAt !==
                undefined
        );
    });

    it("a pinned read that rejects at the pin moves the pin to the newest fully handled block and observes the join there", async () => {
        const h = TestSession.getHarness();
        const { joiner } = await stagePendingJoinMissedByJoinerHandler(h);
        const [joinLog] = (
            await h.channelManager.queryFilter(
                h.channelManager.filters.InboundMessagesProcessed(h.channelId)
            )
        ).slice(-1);
        // a normal transaction mines a block after the JOIN's
        await fundForGas(
            h.getPeer(joiner.index === 0 ? 1 : 0).p2pInstance.chainSigner,
            randomAddress()
        );
        // the node no longer holds the state at the pin; no pending-set event follows
        await h
            .control(joiner)
            .stub.stubFailChainReads("getPendingParticipants", 1, {
                pinnedOnly: true
            })
            .request();
        const observed = await h.execOnHost(
            joiner,
            async (sm, args) => {
                const membership = sm.membershipService;
                const service = sm.channelJoinService;
                const tracked = sm.storage.forceJoin.getJoin();
                if (!tracked) throw new Error("Expected a tracked join");
                // the authorization deadline passed on chain and by the clock
                sm.storage.forceJoin.startJoin(
                    tracked.submissionHeight,
                    (await sm.stateChannelManagerContract.runner!.provider!.getBlock(
                        "latest"
                    ))!.timestamp - 10
                );
                membership.observePendingSetChangedAt(args.joinBlock);
                // every block below the head is fully handled
                const head = (
                    await sm.eventSyncService.readAtHead(async () => 0)
                ).blockNumber;
                sm.storage.eventSync.storeLatestProcessedBlock(
                    sm.channelId,
                    head + 1
                );
                const checkJoin = Reflect.get(service, "checkJoin");
                await Reflect.apply(checkJoin, service, []);
                return {
                    head,
                    pin: Reflect.get(membership, "lastPendingSetChangeBlock"),
                    isCounting:
                        sm.storage.forceJoin.getJoin()?.countingStartsAt !==
                        undefined
                };
            },
            { joinBlock: joinLog.blockNumber }
        );
        expect(
            observed.head,
            "premise: a block above the pin"
        ).to.be.greaterThan(joinLog.blockNumber);
        expect(observed).to.deep.equal({
            head: observed.head,
            pin: observed.head,
            isCounting: true
        });
    });

    it("a pinned read that keeps failing with no later handled block and no synchronization answer is not observed, warns once for the pin and doubles its recheck delay up to four block times", async () => {
        const h = TestSession.getHarness();
        const { joiner } = await stagePendingJoinMissedByJoinerHandler(h);
        const [joinLog] = (
            await h.channelManager.queryFilter(
                h.channelManager.filters.InboundMessagesProcessed(h.channelId)
            )
        ).slice(-1);
        // the synchronization of the failed pinned read gets no answer either
        await h
            .control(joiner)
            .chainReads.failMembershipReads(
                "headBlock",
                Number.MAX_SAFE_INTEGER
            )
            .request();
        // the first six pinned reads fail; the seventh reaches the chain
        const stub = h.control(joiner).stub;
        await stub
            .stubFailChainReads("getPendingParticipants", 6, {
                pinnedOnly: true
            })
            .request();
        await stub.stubRecordMembershipWarnings().request();
        await stub.stubRecordPendingReadRechecks().request();
        const observed = await h.execOnHost(
            joiner,
            async (sm, args) => {
                const membership = sm.membershipService;
                const service = sm.channelJoinService;
                const tracked = sm.storage.forceJoin.getJoin();
                if (!tracked) throw new Error("Expected a tracked join");
                // the authorization deadline passed on chain and by the clock
                sm.storage.forceJoin.startJoin(
                    tracked.submissionHeight,
                    (await sm.stateChannelManagerContract.runner!.provider!.getBlock(
                        "latest"
                    ))!.timestamp - 10
                );
                membership.observePendingSetChangedAt(args.joinBlock);
                const watermark = sm.storage.eventSync.getLatestProcessedBlock(
                    sm.channelId
                );
                const checkJoin = Reflect.get(service, "checkJoin");
                const check = () => Reflect.apply(checkJoin, service, []);
                for (let i = 0; i < 6; i++) await check();
                const isCountingWhileFailing =
                    sm.storage.forceJoin.getJoin()?.countingStartsAt !==
                    undefined;
                // the chain's own answer at the pin lists the joiner
                await check();
                return {
                    hasHandledBlockAbovePin:
                        watermark !== undefined &&
                        watermark - 1 > args.joinBlock,
                    pin: Reflect.get(membership, "lastPendingSetChangeBlock"),
                    isCountingWhileFailing,
                    isCountingAfterAnswer:
                        sm.storage.forceJoin.getJoin()?.countingStartsAt !==
                        undefined
                };
            },
            { joinBlock: joinLog.blockNumber }
        );
        expect(observed).to.deep.equal({
            hasHandledBlockAbovePin: false,
            pin: joinLog.blockNumber,
            isCountingWhileFailing: false,
            isCountingAfterAnswer: true
        });
        const recheckMaxDelayMs = await stub
            .getChainReadRecheckMaxDelayMs()
            .request();
        expect(
            await stub.getPendingReadRecheckDelays().request()
        ).to.deep.equal(
            [1000, 2000, 4000, 8000, 8000, 8000].map((delayMs) =>
                Math.min(delayMs, recheckMaxDelayMs)
            )
        );
        expect(await stub.getMembershipWarningCount().request()).to.equal(1);
    });

    it("a pinned read that answers the join is not pending yet starts the recheck delay over", async () => {
        const h = TestSession.getHarness();
        const { joiner } = await stagePendingJoinMissedByJoinerHandler(h);
        const [joinLog] = (
            await h.channelManager.queryFilter(
                h.channelManager.filters.InboundMessagesProcessed(h.channelId)
            )
        ).slice(-1);
        // the synchronization of the failed pinned read gets no answer either
        await h
            .control(joiner)
            .chainReads.failMembershipReads(
                "headBlock",
                Number.MAX_SAFE_INTEGER
            )
            .request();
        await h.rpcStub.hideChainLogs(joiner.index);
        const stub = h.control(joiner).stub;
        // five pinned reads fail, growing the delay to its cap of four block times;
        // the sixth reaches the chain
        await stub
            .stubFailChainReads("getPendingParticipants", 5, {
                pinnedOnly: true
            })
            .request();
        await stub.stubRecordPendingReadRechecks().request();
        const pin = await h.execOnHost(
            joiner,
            async (sm, args) => {
                const membership = sm.membershipService;
                const service = sm.channelJoinService;
                const forceJoin = sm.storage.forceJoin;
                // the authorization deadline passed on chain and by the clock
                forceJoin.startJoin(
                    forceJoin.getJoin()!.submissionHeight,
                    (await sm.stateChannelManagerContract.runner!.provider!.getBlock(
                        "latest"
                    ))!.timestamp - 10
                );
                // the pin is the block before the JOIN, where the chain lists nobody
                membership.observePendingSetChangedAt(args.joinBlock - 1);
                const pin = Reflect.get(
                    membership,
                    "lastPendingSetChangeBlock"
                );
                // no later handled block: a failed read stays at the pin
                sm.storage.eventSync.storeLatestProcessedBlock(
                    sm.channelId,
                    pin + 1
                );
                const checkJoin = Reflect.get(service, "checkJoin");
                const check = () => Reflect.apply(checkJoin, service, []);
                for (let i = 0; i < 5; i++) await check();
                return pin;
            },
            { joinBlock: joinLog.blockNumber }
        );
        // the synchronization reads again, and finds no log to recover
        await h.control(joiner).chainReads.restoreMembershipReads().request();
        // the chain's own answer at the pin, with the synchronization answering
        const answered = {
            pin,
            isCounting: await h.execOnHost(joiner, async (sm) => {
                const service = sm.channelJoinService;
                await Reflect.apply(
                    Reflect.get(service, "checkJoin"),
                    service,
                    []
                );
                return (
                    sm.storage.forceJoin.getJoin()?.countingStartsAt !==
                    undefined
                );
            })
        };
        expect(answered).to.deep.equal({
            pin: joinLog.blockNumber - 1,
            isCounting: false
        });
        await stub
            .stubFailChainReads("getPendingParticipants", 1, {
                pinnedOnly: true
            })
            .request();
        await h.execOnHost(joiner, async (sm) => {
            const service = sm.channelJoinService;
            const checkJoin = Reflect.get(service, "checkJoin");
            await Reflect.apply(checkJoin, service, []);
        });
        // the answered check armed the fixed wait of four block times and reset the backoff: the next failure waits 1 s again
        const recheckMaxDelayMs = await stub
            .getChainReadRecheckMaxDelayMs()
            .request();
        expect(
            await stub.getPendingReadRecheckDelays().request()
        ).to.deep.equal(
            [1000, 2000, 4000, 8000, 8000, 8000, 1000].map((delayMs) =>
                Math.min(delayMs, recheckMaxDelayMs)
            )
        );
    });

    it("a fresh join submission resets the recheck delay that failed pinned reads grew", async () => {
        const h = TestSession.getHarness();
        const { joiner, prepared } =
            await stagePendingJoinMissedByJoinerHandler(h);
        const [joinLog] = (
            await h.channelManager.queryFilter(
                h.channelManager.filters.InboundMessagesProcessed(h.channelId)
            )
        ).slice(-1);
        // the synchronization of the failed pinned read gets no answer either
        await h
            .control(joiner)
            .chainReads.failMembershipReads(
                "headBlock",
                Number.MAX_SAFE_INTEGER
            )
            .request();
        const stub = h.control(joiner).stub;
        await stub
            .stubFailChainReads(
                "getPendingParticipants",
                Number.MAX_SAFE_INTEGER,
                { pinnedOnly: true }
            )
            .request();
        await stub.stubRecordPendingReadRechecks().request();
        await h.execOnHost(
            joiner,
            async (sm, args) => {
                const membership = sm.membershipService;
                const service = sm.channelJoinService;
                const forceJoin = sm.storage.forceJoin;
                const checkJoin = Reflect.get(service, "checkJoin");
                const check = () => Reflect.apply(checkJoin, service, []);
                // the authorization deadline passed on chain and by the clock
                forceJoin.startJoin(
                    forceJoin.getJoin()!.submissionHeight,
                    (await sm.stateChannelManagerContract.runner!.provider!.getBlock(
                        "latest"
                    ))!.timestamp - 10
                );
                membership.observePendingSetChangedAt(args.joinBlock);
                for (let i = 0; i < 3; i++) await check();
                // the same peer submits its join again; the chain keeps the pending one
                const submitJoin = Reflect.get(service, "submitJoin");
                await Reflect.apply(submitJoin, service, [args.prepared]);
                forceJoin.startJoin(
                    forceJoin.getJoin()!.submissionHeight,
                    (await sm.stateChannelManagerContract.runner!.provider!.getBlock(
                        "latest"
                    ))!.timestamp - 10
                );
                await check();
            },
            { joinBlock: joinLog.blockNumber, prepared }
        );
        // the new join starts the backoff over
        expect(
            await stub.getPendingReadRecheckDelays().request()
        ).to.deep.equal([1000, 2000, 4000, 1000]);
    });

    it("a pinned read that no step answers synchronizes the chain membership: the pin moves to the head block and the join is observed there", async () => {
        const h = TestSession.getHarness();
        const r = await lookUpAfterPinDiscarded(h);
        expect(r.before.pin).to.equal(r.joinBlock);
        expect(
            r.before.head,
            "premise: a block above the pin"
        ).to.be.greaterThan(r.joinBlock);
        expect(r.isPending).to.equal(true);
        expect(r.after.pin).to.equal(r.before.head);
    });

    it("a pinned read that no step answers is answered false at the head block when the chain no longer lists the signer, and the pin moves there", async () => {
        const h = TestSession.getHarness();
        const r = await lookUpAfterConsumedPinDiscarded(h);
        expect(
            r.after.head,
            "premise: a block above the pin"
        ).to.be.greaterThan(r.snapshotBlock);
        expect(r.isPending).to.equal(false);
        expect(r.after.pin).to.equal(r.after.head);
    });

    it("a pinned read that no step answers recovers the inbound block the node lacks through the handlers, which run at the head block's pin", async () => {
        const h = TestSession.getHarness();
        const r = await lookUpWithRecoverableRun(h);
        expect(r.before.pin).to.equal(r.joinBlock - 1);
        expect(r.isPending).to.equal(true);
        expect(r.after.pin).to.equal(r.before.head);
        expect(
            r.events.some(
                (entry) =>
                    entry.event === "onInboundMessagesProcessed" &&
                    entry.pinBlock === r.before.head
            )
        ).to.equal(true);
    });

    it("a pinned read that no step answers, with an inbound run that cannot be recovered, leaves the pin and the join unobserved, and the join check past the deadline arms its recheck", async () => {
        const h = TestSession.getHarness();
        const r = await lookUpWithUnrecoverableRun(h);
        expect(r.isPending).to.equal(undefined);
        expect(r.after.pin).to.equal(r.before.pin);
        expect(r.isCounting).to.equal(false);
        expect(r.delays).to.deep.equal([1000]);
        // one read at the pin per check (the lookup, then the join check): the
        // pin did not move, so the failed read is not made again
        expect(r.readsAtDiscardedBlocks).to.equal(2);
    });

    it("a pinned read whose synchronization gets no head block answer is not observed, leaves the pin and warns once for it over repeated checks", async () => {
        const h = TestSession.getHarness();
        const r = await lookUpWhileHeadReadFails(h, "headBlock");
        expect(r.results).to.deep.equal([
            "not observed",
            "not observed",
            "not observed"
        ]);
        expect(r.after.pin).to.equal(r.before.pin);
        expect(r.warnings).to.equal(1);
    });

    it("a pinned read whose synchronization gets no multicall answer is not observed, leaves the pin and warns once for it over repeated checks", async () => {
        const h = TestSession.getHarness();
        const r = await lookUpWhileHeadReadFails(h, "multicall");
        expect(r.results).to.deep.equal([
            "not observed",
            "not observed",
            "not observed"
        ]);
        expect(r.after.pin).to.equal(r.before.pin);
        expect(r.warnings).to.equal(1);
    });

    it("a pinned read that the chain answers with a revert rejects the lookup with the revert: it is not a failed read and no later step reads again", async () => {
        const h = TestSession.getHarness();
        const r = await lookUpWhilePinnedReadReverts(h);
        expect(r.rejected).to.equal(true);
        expect(r.name).to.not.equal("ChainReadFailedError");
        expect(r.code).to.equal("CALL_EXCEPTION");
        expect(r.observation.chain.failureCodes).to.deep.equal([
            "CALL_EXCEPTION"
        ]);
        expect(r.observation.chain.reads).to.equal(1);
    });

    it("a handler failure inside the synchronization of a pinned read rejects the lookup: it is not taken as a failed read", async () => {
        const h = TestSession.getHarness();
        const r = await lookUpWhileRunHandlerFails(h);
        expect(r.rejected).to.equal(true);
        expect(r.name).to.not.equal("ChainReadFailedError");
        expect(r.warnings).to.equal(1);
    });

    it("a pinned read whose watermark read at the block below it fails too runs the synchronization and answers at the head block", async () => {
        const h = TestSession.getHarness();
        const r = await lookUpWhenWatermarkReadFails(h);
        expect(
            r.head - 1,
            "premise: a handled block above the pin"
        ).to.be.greaterThan(r.joinBlock);
        expect(r.isPending).to.equal(true);
        expect(r.after.pin).to.equal(r.head);
    });

    it("a readable pin is answered by the read at the pin and makes no synchronization read", async () => {
        const h = TestSession.getHarness();
        const r = await lookUpWithReadablePin(h);
        expect(r.isPending).to.equal(true);
        expect(r.after.pin).to.equal(r.before.pin);
        expect(r.calls).to.deep.equal(["getPendingParticipants"]);
    });

    it("two pinned lookups at once over a discarded pin share one synchronization", async () => {
        const h = TestSession.getHarness();
        const r = await lookUpConcurrentlyAfterPinDiscarded(h);
        expect(r.results).to.deep.equal([true, true]);
        expect(r.calls.filter((call) => call === "multicall")).to.have.length(
            1
        );
    });

    it("a force-join check whose window read fails arms a recheck after 1 s, and the recheck requests the dispute once the chain answers", async () => {
        const h = TestSession.getHarness();
        const r = await runForceJoinRecheckAfterFailedWindowRead(h);
        expect(r.read).to.deep.equal({ failed: 1, passed: 1 });
        expect(r.delays).to.deep.equal([1000]);
        expect(r.requestsAfterFailure).to.equal(0);
        expect(r.requests).to.deep.equal([r.forkId]);
        expect(r.isDisputeStarted).to.equal(true);
    });

    it("a force-join check that reads successfully starts the recheck delay over", async () => {
        const h = TestSession.getHarness();
        const r = await runForceJoinChecksAroundAGoodRead(h);
        expect(r.delays).to.deep.equal([1000, 2000, 1000]);
        // only the check that read successfully requested the dispute
        expect(r.requests).to.have.length(1);
    });

    it("a force-join check whose window read fails with the force-join deadline armed arms the recheck and keeps the deadline timer", async () => {
        const h = TestSession.getHarness();
        const r = await runFailedWindowReadWithForceJoinDeadlineArmed(h);
        expect(r.hadDeadlineTimer).to.equal(true);
        expect(r.read).to.deep.equal({ failed: 1, passed: 0 });
        expect(r.delays).to.deep.equal([1000]);
        expect(r.isRecheckArmed).to.equal(true);
        expect(r.isDeadlineTimerKept).to.equal(true);
        expect(r.isDisputeStarted).to.equal(false);
        expect(r.requests).to.deep.equal([]);
    });

    it("an observed join whose dropped-check read of the chain's signer lists gets no answer arms a recheck after one second and keeps the join, and the check that is answered keeps it, as the chain lists the signer", async () => {
        const h = TestSession.getHarness();
        const r = await runJoinCheckWithFailingRead(h, "droppedSignerOnChain");
        expect(r.failed.read.failed).to.equal(1);
        expect(r.delays).to.deep.equal([1000]);
        expect(r.failed.isRecheckArmed).to.equal(true);
        expect(r.failed.isExpiryTimerKept).to.equal(true);
        expect(r.failed.isJoinKept).to.equal(true);
        expect(r.failed.status).to.equal(r.before.status);
        // the chain lists the joiner: the answered check keeps the join
        expect(r.answered.isJoinKept).to.equal(true);
        expect(r.answered.status).to.equal(r.before.status);
        expect(r.requests).to.deep.equal([]);
    });

    it("an unobserved join past its authorization deadline whose read of the chain's time gets no answer arms a recheck after one second and keeps the join and its expiry timer, and the check that is answered keeps them, as the chain lists the signer", async () => {
        const h = TestSession.getHarness();
        const r = await runJoinCheckWithFailingRead(h, "landedBlockchainTime");
        expect(r.failed.read.failed).to.equal(1);
        expect(r.delays).to.deep.equal([1000]);
        expect(r.failed.isRecheckArmed).to.equal(true);
        expect(r.failed.isExpiryTimerKept).to.equal(true);
        expect(r.failed.isJoinKept).to.equal(true);
        expect(r.failed.status).to.equal(r.before.status);
        // the chain lists the joiner: the answered check keeps the join
        expect(r.answered.isJoinKept).to.equal(true);
        expect(r.answered.status).to.equal(r.before.status);
        expect(r.requests).to.deep.equal([]);
    });

    it("an unobserved join past its authorization deadline whose read of the chain's signer lists gets no answer arms a recheck after one second and keeps the join and its expiry timer, and the check that is answered keeps them, as the chain lists the signer", async () => {
        const h = TestSession.getHarness();
        const r = await runJoinCheckWithFailingRead(h, "landedSignerOnChain");
        expect(r.failed.read.failed).to.equal(1);
        expect(r.delays).to.deep.equal([1000]);
        expect(r.failed.isRecheckArmed).to.equal(true);
        expect(r.failed.isExpiryTimerKept).to.equal(true);
        expect(r.failed.isJoinKept).to.equal(true);
        expect(r.failed.status).to.equal(r.before.status);
        // the chain lists the joiner: the answered check keeps the join
        expect(r.answered.isJoinKept).to.equal(true);
        expect(r.answered.status).to.equal(r.before.status);
        expect(r.requests).to.deep.equal([]);
    });

    it("a join the chain does not list, past its authorization deadline, whose read of the chain's time gets no answer arms a recheck and keeps the join, and ends only when the check is answered", async () => {
        const h = TestSession.getHarness();
        const r = await runUnlistedJoinCheckWithFailingRead(
            h,
            "landedBlockchainTime"
        );
        expect(r.failed.read.failed).to.equal(1);
        expect(r.delays).to.deep.equal([1000]);
        expect(r.failed.isRecheckArmed).to.equal(true);
        expect(r.failed.isJoinKept).to.equal(true);
        expect(r.failed.endings).to.equal(0);
        expect(r.answered.endings).to.equal(1);
    });

    it("a join the chain does not list, past its authorization deadline, whose read of the chain's signer lists gets no answer arms a recheck and keeps the join, and ends only when the check is answered", async () => {
        const h = TestSession.getHarness();
        const r = await runUnlistedJoinCheckWithFailingRead(
            h,
            "landedSignerOnChain"
        );
        expect(r.failed.read.failed).to.equal(1);
        expect(r.delays).to.deep.equal([1000]);
        expect(r.failed.isRecheckArmed).to.equal(true);
        expect(r.failed.isJoinKept).to.equal(true);
        expect(r.failed.endings).to.equal(0);
        expect(r.answered.endings).to.equal(1);
    });

    it("a join check past the authorization deadline, with the chain listing the signer and the pinned read answering false, runs the chain membership sync and observes the join at once, arming no recheck", async () => {
        const h = TestSession.getHarness();
        const r = await runJoinCheckWithLostEvent(h, {
            deadlineOffsetSeconds: -10,
            isLogServed: true
        });
        expect(r.checked).to.deep.equal({
            isJoinKept: true,
            isCounting: true,
            isPinSet: true,
            isBoundArmed: false,
            isRecheckArmed: false
        });
    });

    it("a join check before the time bound whose event no node serves leaves the join unobserved and arms the bound and the read recheck, which end with the join", async () => {
        const h = TestSession.getHarness();
        const r = await runJoinCheckWithLostEvent(h, {
            deadlineOffsetSeconds: -10,
            isLogServed: false
        });
        expect(r.checked).to.deep.equal({
            isJoinKept: true,
            isCounting: false,
            isPinSet: false,
            isBoundArmed: true,
            isRecheckArmed: true
        });
        expect(r.ended.isBoundArmed).to.equal(false);
        expect(r.ended.isRecheckArmed).to.equal(false);
    });

    it("a join check at the time bound whose event no node serves treats the join as observed and keeps it", async () => {
        const h = TestSession.getHarness();
        // the bound is the force-join deadline duration after the deadline: long passed
        const r = await runJoinCheckWithLostEvent(h, {
            deadlineOffsetSeconds: -1_000_000,
            isLogServed: false
        });
        expect(r.checked).to.deep.equal({
            isJoinKept: true,
            isCounting: true,
            isPinSet: false,
            isBoundArmed: false,
            isRecheckArmed: false
        });
    });

    it("a join check whose pinned read gets no answer and whose sync cannot recover the event is unobserved before the time bound, with the bound and the recheck armed", async () => {
        const h = TestSession.getHarness();
        const r = await runJoinCheckWithLostEvent(h, {
            deadlineOffsetSeconds: -10,
            isLogServed: false,
            isPinUnreadable: true
        });
        expect(r.checked).to.deep.equal({
            isJoinKept: true,
            isCounting: false,
            isPinSet: true,
            isBoundArmed: true,
            isRecheckArmed: true
        });
    });

    it("a join check whose pinned read gets no answer and whose sync cannot recover the event treats the join as observed at the time bound", async () => {
        const h = TestSession.getHarness();
        const r = await runJoinCheckWithLostEvent(h, {
            deadlineOffsetSeconds: -1_000_000,
            isLogServed: false,
            isPinUnreadable: true
        });
        expect(r.checked).to.deep.equal({
            isJoinKept: true,
            isCounting: true,
            isPinSet: true,
            isBoundArmed: false,
            isRecheckArmed: false
        });
    });

    it("a lost-event wait before the time bound rechecks at a fixed four block times across several unobserved checks, with no doubling and no 1 s reset", async () => {
        const h = TestSession.getHarness();
        const r = await runJoinCheckWithLostEvent(h, {
            deadlineOffsetSeconds: -10,
            isLogServed: false,
            checks: 3
        });
        expect(r.delays).to.deep.equal([
            r.recheckMaxDelayMs,
            r.recheckMaxDelayMs,
            r.recheckMaxDelayMs
        ]);
    });

    it("a join check whose post-sync pinned read gets no answer rechecks with the doubling delay, keeps the failed-read count and the bound armed", async () => {
        const h = TestSession.getHarness();
        const r = await runJoinCheckWithLostEvent(h, {
            deadlineOffsetSeconds: -10,
            isLogServed: true,
            isPostSyncReadFailing: true
        });
        // the sync's own event can run one more check, which doubles the delay
        expect(r.delays[0]).to.equal(1000);
        expect(r.delays).to.not.include(r.recheckMaxDelayMs);
        expect(r.failedReads).to.equal(r.delays.length);
        expect(r.checked.isBoundArmed).to.equal(true);
        expect(r.checked.isRecheckArmed).to.equal(true);
    });

    it("a JOIN that a later handled snapshot consumed is no longer pending at the pin", async () => {
        const h = TestSession.getHarness();
        const joiner = await stagePendingJoinHandledByJoiner(h);
        const isListed = async () =>
            (await h.channelManager.getPendingParticipants(h.channelId)).some(
                (participant) => participant === joiner.address
            );
        expect(await isListed(), "premise: the JOIN is pending").to.equal(true);
        await h.transition.advanceState({
            count: 2,
            waitForFinalization: true
        });
        expect(
            await h.transition.postSnapshotWait(),
            "the snapshot post must land"
        ).to.not.equal(undefined);
        expect(await isListed(), "premise: the snapshot consumed it").to.equal(
            false
        );
        // the joiner's handler moves its pin to the snapshot's block
        await waitFor(
            async () =>
                !(await h.execOnHost(joiner, (sm) =>
                    sm.membershipService.isSignerPendingAtLastPendingSetChange()
                ))
        );
    });

    it("a pending JOIN the chain lists but the joiner has not handled is not observed and starts no force-join counters", async () => {
        const h = TestSession.getHarness();
        const { joiner } = await stagePendingJoinMissedByJoinerHandler(h);
        // the snapshot application runs the joiner's join check
        await recordPendingJoinerChainCalls(h, joiner, "onChainSnapshot");
        await waitForJoinChecks(h, joiner);
        expect(await readSignerMembershipLookups(h, joiner)).to.deep.include({
            isListedPendingOnChain: true,
            isPendingAtLastInbound: false,
            isPendingOnChain: true
        });
        const join = await readTrackedJoin(h, joiner);
        expect(join).to.not.equal(null);
        expect(join!.countingStartsAt).to.equal(undefined);
        expect(await h.control(joiner).query.getStatus().request()).to.equal(
            Status.PENDING_PARTICIPANT
        );
    });

    it("a seated participant absent from the pinned and the head pending sets is not pending on chain", async () => {
        const h = TestSession.getHarness();
        await stageObservedPendingJoin(h);
        expect(
            await readSignerMembershipLookups(h, h.getPeer(0))
        ).to.deep.include({
            isListedPendingOnChain: false,
            isPendingAtLastInbound: false,
            isPendingOnChain: false
        });
    });

    it("a participant seated on chain with no pending entry is on chain", async () => {
        const h = TestSession.getHarness();
        await stageObservedPendingJoin(h);
        expect(
            await readSignerMembershipLookups(h, h.getPeer(0))
        ).to.deep.include({
            isSeatedOnChain: true,
            isListedPendingOnChain: false,
            isOnChain: true
        });
    });

    it("a joiner pending on chain whose inbound event it has not handled is on chain", async () => {
        const h = TestSession.getHarness();
        const { joiner } = await stagePendingJoinMissedByJoinerHandler(h);
        expect(await readSignerMembershipLookups(h, joiner)).to.deep.include({
            isSeatedOnChain: false,
            isListedPendingOnChain: true,
            isPendingAtLastInbound: false,
            isOnChain: true
        });
    });

    it("a snapshot participant unknown to the cache while a JOIN is pending is admitted, not blacklisted", async () => {
        const h = TestSession.getHarness();
        await stageObservedPendingJoin(h, 1);
        expect(await relayAfterEligibilityReset(h)).to.equal(0);
        const receiver = h.control(h.getPeer(0));
        expect(
            await receiver.query.isBlacklisted(h.getPeer(1).address).request()
        ).to.equal(false);
        expect(
            await receiver.query.isConnectedTo(h.getPeer(1).address).request()
        ).to.equal(true);
    });

    it("a handler failure applying a recovered slash log during a refresh throws instead of reporting the refresh unavailable", async () => {
        const outcome = await refreshWithFailedRecoveredSlash();
        expect(outcome.refreshed).to.equal(null);
        expect(outcome.error).to.contain("stubbed slash handler failure");
    });

    it("a handler failure applying a recovered inbound log during a refresh throws instead of reporting the refresh unavailable", async () => {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 0);
        const outcome = await refreshWithFailedRecoveredInboundBlock(h);
        expect(outcome.refreshed).to.equal(null);
        expect(outcome.error).to.contain(
            "stubbed onInboundMessagesProcessed failure"
        );
    });

    it("a delivered join event makes a pending-only sender a cache hit", async () => {
        const h = TestSession.getHarness();
        const prepared = await h.scenario.syncSpectatorAndPrepareJoin(0);
        const control = h.control(h.getPeer(0));
        await control.stub.observeAdmission().request();
        try {
            await prepared.joiner.p2pInstance.p2pSigner.joinChannel(
                prepared.confirmation,
                prepared.expectedSnapshotHash,
                prepared.expectedForkId
            );
            await h.assert.storage.honestPeersObserveInboundMessageWait();
            await waitFor(
                async () =>
                    (await control.query
                        .getSourceEligibility(prepared.joiner.address)
                        .request()) === SourceEligibility.ELIGIBLE
            );
            const result = await h.execOnHost(
                h.getPeer(0),
                (sm, args) =>
                    sm.membershipService.resolveSourceEligibility(args.source),
                { source: prepared.joiner.address }
            );
            const reads = await control.stub
                .getAdmissionObservation()
                .request();
            expect(result).to.equal(SourceEligibility.ELIGIBLE);
            expect(reads.chainReads).to.equal(0);
            expect(reads.localMembershipReads).to.equal(0);
        } finally {
            await control.stub.restoreAdmissionObservation().request();
        }
    });

    it("a JOIN in the linked part above a missing inbound block is eligible after a pushed snapshot", async () => {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 0);
        const lagging = h.getPeer(2);
        // exactly one inbound log is lost, so the next one still lands and the
        // store tip moves above the hole
        const dropped = await h.rpcStub.dropInboundMessageLogs(lagging.index, {
            dropCount: 1
        });
        await h.join.forceInboundJoinWait({
            participant: h.getPeer(0).address,
            observePeerIndices: [0, 1]
        });
        await dropped.waitUntilDropped();
        // a new participant's JOIN lands above the hole
        const { participant } = await h.join.forceInboundJoinWait();

        const result = await publishChainSnapshotEligibility(
            h,
            lagging.index,
            participant,
            { reset: true }
        );

        // premise - the range from the tip down to the snapshot is truncated,
        // and the snapshot itself does not list the new participant
        expect(result.missingBlockHash).to.not.equal(null);
        expect(result.linkedBlockCount).to.equal(1);
        expect(result.inSnapshot).to.equal(false);
        expect(result.eligibility).to.equal(SourceEligibility.ELIGIBLE);
        await dropped.release();
    });

    it("a pushed snapshot preserves unconsumed pending JOINs without a membership read", async () => {
        const h = TestSession.getHarness();
        const prepared = await h.scenario.syncSpectatorAndPrepareJoin(0);
        await prepared.joiner.p2pInstance.p2pSigner.joinChannel(
            prepared.confirmation,
            prepared.expectedSnapshotHash,
            prepared.expectedForkId
        );
        await h.assert.storage.honestPeersObserveInboundMessageWait();
        const observer = h.getPeer(0);
        const control = h.control(observer);
        await control.stub.observeAdmission().request();
        try {
            const result = await publishChainSnapshotEligibility(
                h,
                observer.index,
                prepared.joiner.address
            );
            expect(result.eligibility).to.equal(SourceEligibility.ELIGIBLE);
            const reads = await control.stub
                .getAdmissionObservation()
                .request();
            expect(reads.chainReads).to.equal(0);
            expect(reads.localMembershipReads).to.equal(0);
        } finally {
            await control.stub.restoreAdmissionObservation().request();
        }
    });

    describe("connect membership reuse", function () {
        it("already-open join forwards supplied and default balances with an internal deadline", async function () {
            const h = TestSession.getHarness();
            await h.setup(4, { autoConnect: false });
            const channelId = ethers.keccak256(
                ethers.AbiCoder.defaultAbiCoder().encode(
                    ["string"],
                    [h.options.channelId]
                )
            );
            await h.lifecycle.openChannelForParticipants([0, 1]);
            await h.network.joinSelectedKey([0, 1], String(channelId));

            expect(
                await h
                    .getPeer(2)
                    .p2pInstance.p2pSigner.connectToChannel(channelId, {
                        shouldJoin: true,
                        balance: { amount: 321n, data: "0x1234" }
                    })
            ).to.equal(true);
            expect(
                await h
                    .getPeer(3)
                    .p2pInstance.p2pSigner.connectToChannel(channelId, {
                        shouldJoin: true
                    })
            ).to.equal(true);
            expect(
                await Promise.all(
                    [2, 3].map((index) =>
                        h.control(h.getPeer(index)).query.getStatus().request()
                    )
                )
            ).to.deep.equal([
                Status.PENDING_PARTICIPANT,
                Status.PENDING_PARTICIPANT
            ]);
        });

        it("finite matchmaking timeout does not settle a first-join receipt wait", async function () {
            const h = TestSession.getHarness();
            const prepared = await h.scenario.syncSpectatorAndPrepareJoin(0);
            const release = await h.rpcStub.holdMembershipReceipt(
                prepared.joiner.index,
                "joinChannel"
            );
            let settled = false;
            const connect = prepared.joiner.p2pInstance.p2pSigner
                .connectToChannel(h.channelId, {
                    shouldJoin: true,
                    timeoutMs: 25
                })
                .finally(() => {
                    settled = true;
                });
            try {
                await waitFor(
                    () =>
                        h
                            .control(prepared.joiner)
                            .stub.getHeldMembershipReceiptCount()
                            .request()
                            .then((count) => count === 1),
                    h.event.protocolEventTimeoutMs()
                );
                await sleep(50);
                expect(settled).to.equal(false);
                await release();
                expect(await connect).to.equal(true);
            } finally {
                await release();
            }
        });

        it("finite matchmaking timeout does not settle a top-up receipt wait", async function () {
            const h = TestSession.getHarness();
            const prepared = await h.scenario.syncSpectatorAndPrepareJoin(0);
            expect(
                await prepared.joiner.p2pInstance.p2pSigner.joinChannel(
                    prepared.confirmation,
                    prepared.expectedSnapshotHash,
                    prepared.expectedForkId
                )
            ).to.equal(true);
            const release = await h.rpcStub.holdMembershipReceipt(
                prepared.joiner.index,
                "topUpBalance"
            );
            let settled = false;
            const connect = prepared.joiner.p2pInstance.p2pSigner
                .connectToChannel(h.channelId, {
                    shouldJoin: true,
                    balance: { amount: 9n, data: "0xbeef" },
                    timeoutMs: 25
                })
                .finally(() => {
                    settled = true;
                });
            try {
                await waitFor(
                    () =>
                        h
                            .control(prepared.joiner)
                            .stub.getHeldMembershipReceiptCount()
                            .request()
                            .then((count) => count === 1),
                    h.event.protocolEventTimeoutMs()
                );
                await sleep(50);
                expect(settled).to.equal(false);
                await release();
                expect(await connect).to.equal(true);
            } finally {
                await release();
            }
        });

        it("pending participant without balance sends zero transactions and returns true", async function () {
            const h = TestSession.getHarness();
            const prepared = await h.scenario.syncSpectatorAndPrepareJoin(0);
            expect(
                await prepared.joiner.p2pInstance.p2pSigner.joinChannel(
                    prepared.confirmation,
                    prepared.expectedSnapshotHash,
                    prepared.expectedForkId
                )
            ).to.equal(true);
            expect(
                await prepared.joiner.p2pInstance.p2pSigner.connectToChannel(
                    h.channelId,
                    { shouldJoin: true }
                )
            ).to.equal(true);
            expect(
                await h.control(prepared.joiner).query.getStatus().request()
            ).to.equal(Status.PENDING_PARTICIPANT);
        });

        it("pending participant with balance sends one top-up transaction and returns true after its receipt", async function () {
            const h = TestSession.getHarness();
            const prepared = await h.scenario.syncSpectatorAndPrepareJoin(0);
            expect(
                await prepared.joiner.p2pInstance.p2pSigner.joinChannel(
                    prepared.confirmation,
                    prepared.expectedSnapshotHash,
                    prepared.expectedForkId
                )
            ).to.equal(true);
            expect(
                await prepared.joiner.p2pInstance.p2pSigner.connectToChannel(
                    h.channelId,
                    {
                        shouldJoin: true,
                        balance: { amount: 9n, data: "0xbeef" }
                    }
                )
            ).to.equal(true);
            expect(
                await h.control(prepared.joiner).query.getStatus().request()
            ).to.equal(Status.PENDING_PARTICIPANT);
        });

        it("participating signer without balance sends zero transactions and returns true", async function () {
            const h = TestSession.getHarness();
            const joiner = await h.scenario.spectatorPromotedViaJoinChannelWait(
                {
                    postPromotionTransitions: 0
                }
            );
            expect(
                await joiner.p2pInstance.p2pSigner.connectToChannel(
                    h.channelId,
                    { shouldJoin: true }
                )
            ).to.equal(true);
            expect(
                await h.control(joiner).query.getStatus().request()
            ).to.equal(Status.PARTICIPATING);
        });

        it("participating signer with balance sends one top-up transaction and returns true after its receipt", async function () {
            const h = TestSession.getHarness();
            const joiner = await h.scenario.spectatorPromotedViaJoinChannelWait(
                {
                    postPromotionTransitions: 0
                }
            );
            expect(
                await joiner.p2pInstance.p2pSigner.connectToChannel(
                    h.channelId,
                    {
                        shouldJoin: true,
                        balance: { amount: 11n, data: "0xcafe" }
                    }
                )
            ).to.equal(true);
            expect(
                await h.control(joiner).query.getStatus().request()
            ).to.equal(Status.PARTICIPATING);
        });
    });

    describe("joinChannel", function () {
        it("marks PENDING_PARTICIPANT before invoking join submission", async function () {
            const h = TestSession.getHarness();
            const prepared = await h.scenario.syncSpectatorAndPrepareJoin(0);
            const releaseSubmission = await h.rpcStub.holdMembershipSubmission(
                prepared.joiner.index,
                "joinChannel"
            );
            try {
                const join = prepared.joiner.p2pInstance.p2pSigner.joinChannel(
                    prepared.confirmation,
                    prepared.expectedSnapshotHash,
                    prepared.expectedForkId
                );
                await waitFor(
                    async () =>
                        (await h
                            .control(prepared.joiner)
                            .stub.getHeldMembershipReceiptCount()
                            .request()) === 1,
                    h.event.protocolEventTimeoutMs()
                );
                expect(
                    await h.control(prepared.joiner).query.getStatus().request()
                ).to.equal(Status.PENDING_PARTICIPANT);
                await releaseSubmission();
                expect(await join).to.equal(true);
            } finally {
                await releaseSubmission();
            }
        });

        it("a duplicate first join while submission is pending shares the running submission", async function () {
            const h = TestSession.getHarness();
            const prepared = await h.scenario.syncSpectatorAndPrepareJoin(0);
            const join = () =>
                prepared.joiner.p2pInstance.p2pSigner.joinChannel(
                    prepared.confirmation,
                    prepared.expectedSnapshotHash,
                    prepared.expectedForkId
                );
            const [first, duplicate] = await Promise.all([join(), join()]);
            expect(first).to.equal(true);
            expect(duplicate).to.equal(true);
            expect(
                await h.control(prepared.joiner).query.getStatus().request()
            ).to.equal(Status.PENDING_PARTICIPANT);
        });

        it("direct joinChannel receipt failure restores SYNCED", async function () {
            const h = TestSession.getHarness();
            const prepared = await h.scenario.syncSpectatorAndPrepareJoin(0);
            const restore = await h.rpcStub.failMembershipReceipt(
                prepared.joiner.index,
                "joinChannel"
            );
            try {
                expect(
                    await prepared.joiner.p2pInstance.p2pSigner.joinChannel(
                        prepared.confirmation,
                        prepared.expectedSnapshotHash,
                        prepared.expectedForkId
                    )
                ).to.equal(false);
                expect(
                    await h.control(prepared.joiner).query.getStatus().request()
                ).to.equal(Status.SYNCED);
                expect(
                    await new TargetedChannelJoinFixture(h).isDisposed(
                        prepared.joiner
                    )
                ).to.equal(false);
            } finally {
                await restore();
            }
        });

        it("uncertain join submission preserves pending protection", async function () {
            const h = TestSession.getHarness();
            const prepared = await h.scenario.syncSpectatorAndPrepareJoin(0);
            const restore = await h.rpcStub.failMembershipSubmissionUncertain(
                prepared.joiner.index,
                "joinChannel"
            );
            try {
                expect(
                    await prepared.joiner.p2pInstance.p2pSigner.joinChannel(
                        prepared.confirmation,
                        prepared.expectedSnapshotHash,
                        prepared.expectedForkId
                    )
                ).to.equal(false);
                expect(
                    await h.control(prepared.joiner).query.getStatus().request()
                ).to.equal(Status.PENDING_PARTICIPANT);
                expect(
                    await readTrackedJoin(h, h.getPeer(prepared.joiner.index))
                ).to.not.equal(null);
                expect(
                    await new TargetedChannelJoinFixture(h).isDisposed(
                        prepared.joiner
                    )
                ).to.equal(false);
            } finally {
                await restore();
            }
        });

        it("direct joinChannel revert after pending preserves the channel", async function () {
            const h = TestSession.getHarness();
            const prepared = await h.scenario.syncSpectatorAndPrepareJoin(0);
            expect(
                await prepared.joiner.p2pInstance.p2pSigner.joinChannel(
                    prepared.confirmation,
                    prepared.expectedSnapshotHash,
                    prepared.expectedForkId
                )
            ).to.equal(true);
            expect(
                await h.control(prepared.joiner).query.getStatus().request()
            ).to.equal(Status.PENDING_PARTICIPANT);

            let message = "";
            try {
                await prepared.joiner.p2pInstance.p2pSigner.joinChannel(
                    prepared.confirmation,
                    prepared.expectedSnapshotHash,
                    prepared.expectedForkId
                );
            } catch (error) {
                message =
                    error instanceof Error ? error.message : String(error);
            }
            expect(message).to.contain("joinChannel requires SYNCED status");
            expect(
                await h.control(prepared.joiner).query.getStatus().request()
            ).to.equal(Status.PENDING_PARTICIPANT);
            expect(
                await new TargetedChannelJoinFixture(h).isDisposed(
                    prepared.joiner
                )
            ).to.equal(false);
        });

        it("direct joinChannel revert after participating preserves the channel", async function () {
            const h = TestSession.getHarness();
            const joiner = await h.scenario.spectatorPromotedViaJoinChannelWait(
                {
                    postPromotionTransitions: 0
                }
            );
            const prepared = await h.join.buildJoinChannelConfirmation({
                joiner,
                channelId: h.channelId
            });

            let message = "";
            try {
                await joiner.p2pInstance.p2pSigner.joinChannel(
                    prepared.confirmation,
                    prepared.expectedSnapshotHash,
                    prepared.expectedForkId
                );
            } catch (error) {
                message =
                    error instanceof Error ? error.message : String(error);
            }
            expect(message).to.contain("joinChannel requires SYNCED status");
            expect(
                await h.control(joiner).query.getStatus().request()
            ).to.equal(Status.PARTICIPATING);
            expect(
                await new TargetedChannelJoinFixture(h).isDisposed(joiner)
            ).to.equal(false);
        });

        it("replayed after the joiner is already PARTICIPATING → rejected on status, membership untouched", async function () {
            const h = TestSession.getHarness();
            const joiner =
                await h.scenario.spectatorPromotedViaJoinChannelWait();

            expect(
                await h.control(joiner).query.getStatus().request()
            ).to.equal(Status.PARTICIPATING);

            // the same confirmation the promotion used, replayed
            const prepared = await h.join.buildJoinChannelConfirmation({
                joiner,
                channelId: h.channelId
            });

            let message = "no throw";
            try {
                await joiner.p2pInstance.p2pSigner.joinChannel(
                    prepared.confirmation,
                    prepared.expectedSnapshotHash,
                    prepared.expectedForkId
                );
            } catch (e) {
                message = e instanceof Error ? e.message : String(e);
            }

            expect(message).to.contain("joinChannel requires SYNCED status");
            // the guard runs before any status change or force-join bookkeeping
            expect(
                await h.control(joiner).query.getStatus().request()
            ).to.equal(Status.PARTICIPATING);
        });
    });

    describe("topUpBalance", function () {
        it("a synced non-participant tops up → rejected on status", async function () {
            const h = TestSession.getHarness();
            const { joiner } = await h.scenario.syncSpectatorAndPrepareJoin();

            expect(
                await h.control(joiner).query.getStatus().request()
            ).to.equal(Status.SYNCED);

            const prepared = await h.join.buildJoinChannelConfirmation({
                joiner,
                channelId: h.channelId
            });

            let message = "no throw";
            try {
                await joiner.p2pInstance.p2pSigner.topUpBalance(
                    prepared.confirmation,
                    prepared.expectedSnapshotHash,
                    prepared.expectedForkId
                );
            } catch (e) {
                message = e instanceof Error ? e.message : String(e);
            }

            expect(message).to.contain(
                "topUpBalance requires PARTICIPATING or PENDING_PARTICIPANT status"
            );
        });
    });

    describe("force join dispute", function () {
        it("no recorded join submission height → nothing disputed", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);

            // any dispute this would raise is recorded instead of submitted
            const recorder = await h.rpcStub.recordDisputeSubmissions(
                observer.index
            );

            expect(
                await checkForceJoinOnLatestBlock(h, observer)
            ).to.deep.equal({ disputeStarted: false, markerRetained: false });

            expect(await recorder.submissions()).to.deep.equal([]);
            h.assert.dispute.noDisputes();
            await recorder.restore();
        });

        it("force join waits for its JOIN to land and submits only once at the block bound", async function () {
            const run = await runForceJoinBlockBound(TestSession.getHarness(), {
                holdJoinSubmission: true
            });
            expect(run.beforeLanding).to.deep.equal({
                disputeStarted: false,
                markerRetained: true,
                submissions: 0
            });
            expect(run.atBound.latestBlockHeight).to.equal(
                run.firstCountedHeight + run.bound
            );
            expect(run.atBound.disputeStarted).to.equal(true);
            expect(run.submissionsAtBound).to.equal(1);
            expect(run.submissionsAfterRecheck).to.equal(1);
        });

        it("U77: after the agreementTime grace, fires exactly at the first counted block + participants + 1", async function () {
            // A real joiner observes its own landed join; the founders omit
            // it and author through the grace, below the bound and at it.
            const run = await runForceJoinBlockBound(TestSession.getHarness());

            expect(run.belowBound.countingFromHeight).to.equal(
                run.firstCountedHeight
            );
            expect(run.belowBound.latestBlockHeight).to.equal(
                run.firstCountedHeight + run.bound - 1
            );
            expect(run.belowBound.disputeStarted).to.equal(false);
            expect(run.submissionsBelowBound).to.equal(0);

            expect(run.atBound.latestBlockHeight).to.equal(
                run.firstCountedHeight + run.bound
            );
            expect(run.atBound.disputeStarted).to.equal(true);
            expect(run.submissionsAtBound).to.equal(1);
        });
    });

    describe("own exit block", function () {
        it("a clean leave everyone signed → snapshot path, force-exit flag kept", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);

            const leaverIndex = await h.transition.participantLeaveWait();
            const leaver = h.getPeer(leaverIndex);

            expect(
                await h.control(leaver).query.getStatus().request()
            ).to.equal(Status.SYNCED);
            // the posted snapshot lands the exit; a started exit is never
            // retracted
            expect(
                await h.control(leaver).query.getForceExit().request()
            ).to.equal(true);
        });

        it("a leaver whose membership ended joins again on the same runtime → the new membership clears the force-exit flag and its dispute carries no self-removal", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);

            const leaverIndex = await h.transition.participantLeaveWait();
            const leaver = h.getPeer(leaverIndex);
            const remainingPeerIndices = [0, 1, 2].filter(
                (index) => index !== leaverIndex
            );
            await h.event.waitUntilLeftChannel(leaverIndex);
            expect(
                await h.control(leaver).query.getForceExit().request()
            ).to.equal(true);

            // the same runtime joins again: its pending join is already a new membership
            await h.join.joinChannelWait({ joiner: leaver });
            expect(
                await h.control(leaver).query.getForceExit().request()
            ).to.equal(false);
            await h.assert.storage.honestPeersObserveInboundMessageWait({
                peerIndices: remainingPeerIndices
            });
            await h.transition.advanceState({
                count: 1,
                waitForPeers: remainingPeerIndices
            });
            await h.event.waitUntilPeerStatus(
                leaverIndex,
                Status.PARTICIPATING
            );

            expect(
                await h.control(leaver).query.getForceExit().request()
            ).to.equal(false);
            const { dispute } =
                await h.dispute.fetchConstructedDispute(leaverIndex);
            expect(dispute.input.selfRemoval).to.equal(false);
        });
    });
});
