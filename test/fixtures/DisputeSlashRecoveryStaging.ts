// @spec-test-coverage-ignore: real kill and authoritative event recovery staging
import { slashByRejectedProof } from "./InvalidTransitionPredecessorStaging";
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import {
    type PresignedJoin,
    assertPresignedJoinAdmitsNoOne,
    presignOwnJoinWhileMember
} from "./PresignedJoinStaging";
import { SourceEligibility } from "@/stateManager/membership/MembershipService";
import {
    DisputeFraudProofType,
    toSolidityDisputeFraudProofType
} from "@/types/sol-enums";
import { Codec, Type, hash } from "@/utils";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

export async function assertKilledOpenerSubmissionRace(
    h: MathPeerTestHarness,
    closed: boolean,
    options: {
        observeSlashBeforeRefusal?: boolean;
        killAfterAcceptance?: boolean;
    } = {}
): Promise<void> {
    const { forkId, spammer, killer } =
        await h.scenario.stageUnkilledSpamDispute({
            killerIndex: 2,
            beforeDispute: async () => {
                for (const peer of h.peers) {
                    await h
                        .control(peer)
                        .stub.stubHoldReductionTasks()
                        .request();
                    if (peer.index !== 0)
                        await h.dispute.suppressDisputeInitiation([peer.index]);
                }
            }
        });
    const target = h.getPeer(0);
    const supporting = await h.dispute.fetchConstructedDispute(
        target.index,
        forkId
    );
    const dropped = options.observeSlashBeforeRefusal
        ? undefined
        : await h.rpcStub.dropSlashLogs(target.index);
    const recording = await h.rpcStub.recordDisputeSubmissions(target.index, {
        hold: true,
        forward: true
    });
    await h.control(target).stub.recordSlashRecoveries().request();
    const attempt = h.execOnHost(target, async (sm) => {
        await sm.disputeManager.dispute(sm.forkId);
        return { marker: sm.storage.disputes.didIDispute(sm.forkId) };
    });
    try {
        await recording.waitUntilHeld();
        const first = Codec.decode(
            (await recording.submissions())[0].encodedDispute,
            Type.Dispute
        );
        expect(first.input.requireExistingDisputeWindow).to.equal(true);
        expect(first.input.onChainSlashes).to.not.include(spammer.address);
        if (options.killAfterAcceptance) {
            await recording.release();
            await attempt;
        }
        await h.execOnHost(
            killer,
            async (sm, args) => {
                const dispute = sm.storage.disputeFraudProofs
                    .getDisputeFraudProofs()
                    .find(
                        (proof) =>
                            proof.dispute.input.disputer === args.spammer &&
                            proof.dispute.input.forkId === args.forkId
                    )?.dispute;
                if (!dispute) throw new Error("The opener dispute is missing");
                await sm.disputeManager.killDispute(dispute);
            },
            { spammer: spammer.address, forkId }
        );
        await dropped?.waitUntilDropped();
        expect(
            await h.query.onChainSlashedParticipants(killer.index)
        ).to.include(spammer.address);
        // the target's event handlers saw the slash and the kill
        const handledSlashEvents = () =>
            h.event.getEventCallCounts(target.index, [
                "onChainSlashed",
                "onDisputeKilled"
            ]);
        if (options.observeSlashBeforeRefusal)
            await waitFor(async () => handledSlashEvents() > 0);
        else expect(handledSlashEvents()).to.equal(0);
        const [killedLog] = await h.channelManager.queryFilter(
            h.channelManager.filters.DisputeKilled(h.channelId)
        );
        if (!killedLog) throw new Error("The opener kill log is missing");
        const slashTimestamp = (await killedLog.getBlock()).timestamp;
        if (closed) {
            const created = Number(
                await h.channelManager.getDisputeWindowCreationTimestamp(
                    h.channelId,
                    forkId
                )
            );
            await waitFor(async () =>
                h.execOnHost(
                    killer,
                    async (sm, args) =>
                        Number(
                            (
                                await sm.stateChannelManagerContract.isKillPeriodExpired(
                                    sm.channelId,
                                    args.forkId
                                )
                            ).blockTimestamp
                        ) >=
                        args.created + sm.timeConfig.evidenceTime,
                    { forkId, created }
                )
            );
        }
        await recording.release();
        const result = {
            ...(await attempt),
            recoveries: await h
                .control(target)
                .stub.getSlashRecoveryCount()
                .request()
        };
        expect(result.recoveries).to.equal(closed ? 1 : 0);
        expect(result.marker).to.equal(true);
        const submissions = await recording.submissions();
        expect(submissions).to.have.length(closed ? 2 : 1);
        const last = Codec.decode(
            submissions[submissions.length - 1].encodedDispute,
            Type.Dispute
        );
        expect(last.input.requireExistingDisputeWindow).to.equal(!closed);
        if (closed) {
            expect(last.input.onChainSlashes).to.include(spammer.address);
            const recovered = await h.execOnHost(
                target,
                async (sm, args) => ({
                    before: await sm.stateChannelManagerContract.getOnChainSlashedParticipantsUpToTimestamp(
                        sm.channelId,
                        args.timestamp - 1
                    ),
                    at: await sm.stateChannelManagerContract.getOnChainSlashedParticipantsUpToTimestamp(
                        sm.channelId,
                        args.timestamp
                    ),
                    repeated: await sm.eventSyncService.recoverOnChainSlashes(
                        sm.channelId
                    ),
                    alreadyObservedSinceConstruction:
                        await sm.eventSyncService.recoverOnChainSlashes(
                            sm.channelId,
                            []
                        )
                }),
                { timestamp: slashTimestamp }
            );
            expect(recovered.before).to.not.include(spammer.address);
            expect(recovered.at).to.include(spammer.address);
            expect(recovered.repeated).to.equal(false);
            expect(recovered.alreadyObservedSinceConstruction).to.equal(true);
        } else {
            // The original opener is gone, but acceptance still supplies this
            // contribution's reason. The auditor must not depend on an opener.
            const verdict = await h.dispute.auditDispute(
                killer.index,
                Codec.decode(submissions[0].encodedDispute, Type.Dispute)
            );
            expect(verdict.outcome).to.equal("returned");
            if (verdict.outcome === "returned")
                expect(verdict.isValid).to.equal(true);
        }
        if (options.killAfterAcceptance) {
            const contract = killer.p2pInstance.stateChannelManagerContract;
            const proof = {
                proofType: toSolidityDisputeFraudProofType(
                    DisputeFraudProofType.InvalidDisputeReason
                ),
                participant: target.address,
                dispute: last,
                encodedProof: Codec.encode(
                    {
                        latestStateSnapshot:
                            supporting.auditingData.latestStateSnapshot
                    },
                    DisputeFraudProofType.InvalidDisputeReason
                )
            };
            const simulated = await contract.multicall.staticCall([
                contract.interface.encodeFunctionData(
                    "applyDisputeFraudProofs",
                    [[proof]]
                ),
                contract.interface.encodeFunctionData("getWindowCommitments", [
                    h.channelId,
                    forkId
                ])
            ]);
            const [commitments] = contract.interface.decodeFunctionResult(
                "getWindowCommitments",
                simulated[1]
            );
            expect(commitments).to.include(
                hash(Codec.encode(last, Type.Dispute))
            );
        }
        expect(
            await h.query.onChainSlashedParticipants(killer.index)
        ).to.not.include(target.address);
    } finally {
        await recording.release();
        await recording.restore();
        await h.control(target).stub.restoreSlashRecoveries().request();
        await dropped?.release();
        for (const peer of h.getActiveHonestPeers())
            await h.control(peer).stub.restoreReductionTasks(true).request();
    }
    await h.dispute.resolveDisputeWait({ forkId, honestPeerIndices: [0, 2] });
}

export async function assertDirectSlashRecovery(
    h: MathPeerTestHarness,
    failRead: boolean
): Promise<void> {
    await h.lifecycle.start(3, 0);
    await h.control(h.getPeer(0)).stub.stubCountChainLogQueries().request();
    const result = await h.execOnHost(
        h.getPeer(0),
        async (sm, args) => {
            const contract = sm.stateChannelManagerContract;
            const provider = contract.runner!.provider!;
            const original = provider.call.bind(provider);
            const selector = contract.interface
                .getFunction("getOnChainSlashedParticipants")!
                .selector.slice(2);
            if (args.failRead) {
                provider.call = async (transaction) => {
                    if (String(transaction.data).includes(selector))
                        throw new Error("slash source unavailable");
                    return original(transaction);
                };
            }
            try {
                const changed = await sm.eventSyncService.recoverOnChainSlashes(
                    sm.channelId
                );
                return { changed, error: null };
            } catch (error) {
                return {
                    changed: null,
                    error:
                        error instanceof Error ? error.message : String(error)
                };
            } finally {
                provider.call = original;
            }
        },
        { failRead }
    );
    expect(
        await h.control(h.getPeer(0)).stub.getChainLogQueryCount().request()
    ).to.equal(0);
    await h.control(h.getPeer(0)).stub.restoreChainLogQueries().request();
    if (failRead) expect(result.error).to.contain("slash source unavailable");
    else expect(result).to.deep.equal({ changed: false, error: null });
}

/**
 * An unkilled spam dispute whose opener peer 2 kills while peer 0 (the
 * target) loses the slash and kill logs, so the target has not handled the
 * slash.
 */
async function killSpammerWhileTargetLosesSlashLogs(
    h: MathPeerTestHarness,
    whileSpammerIsMember?: () => Promise<void>
) {
    const { forkId, spammer, killer } =
        await h.scenario.stageUnkilledSpamDispute({
            killerIndex: 2,
            beforeDispute: async () => {
                await whileSpammerIsMember?.();
                for (const peer of h.peers) {
                    await h.dispute.suppressDisputeInitiation([peer.index]);
                    await h
                        .control(peer)
                        .stub.stubHoldReductionTasks()
                        .request();
                }
            }
        });
    const target = h.getPeer(0);
    const dropped = await h.rpcStub.dropSlashLogs(0);
    try {
        await h.execOnHost(
            killer,
            async (sm, args) => {
                const proof = sm.storage.disputeFraudProofs
                    .getDisputeFraudProofs()
                    .find(
                        (candidate) =>
                            candidate.dispute.input.disputer === args.spammer &&
                            candidate.dispute.input.forkId === args.forkId
                    );
                if (!proof)
                    throw new Error("The invalid opener proof is missing");
                await sm.disputeManager.killDispute(proof.dispute);
            },
            { spammer: spammer.address, forkId }
        );
        await dropped.waitUntilDropped();
    } catch (error) {
        await dropped.release();
        for (const peer of h.getActiveHonestPeers())
            await h.control(peer).stub.restoreReductionTasks(true).request();
        throw error;
    }
    return { forkId, spammer, target, dropped };
}

export async function assertRecoveredSlashQueriesExhausted(
    h: MathPeerTestHarness
): Promise<void> {
    const { target, dropped } = await killSpammerWhileTargetLosesSlashLogs(h);
    try {
        await h.control(target).stub.stubHideChainLogs().request();
        try {
            await expect(
                h.execOnHost(target, (sm) =>
                    sm.eventSyncService.recoverOnChainSlashes(sm.channelId)
                )
            ).to.be.rejectedWith("did not recover the authoritative set");
            expect(
                await h.control(target).stub.getChainLogQueryCount().request()
            ).to.equal(3);
        } finally {
            await h.control(target).stub.restoreChainLogQueries().request();
        }
    } finally {
        await dropped.release();
        for (const peer of h.getActiveHonestPeers())
            await h.control(peer).stub.restoreReductionTasks(true).request();
    }
}

/**
 * The target recovers the lost slash: the recovery dispatches it once (the
 * node's handled slashes then hold it), keeps the kill timestamp, and a
 * repeated recovery finds it handled and reports no change.
 */
export async function assertRecoveredSlashTimestampAndDedup(
    h: MathPeerTestHarness
): Promise<void> {
    const { spammer, target, dropped } =
        await killSpammerWhileTargetLosesSlashLogs(h);
    try {
        const [log] = await h.channelManager.queryFilter(
            h.channelManager.filters.DisputeKilled(h.channelId)
        );
        const timestamp = (await log.getBlock()).timestamp;
        const result = await h.execOnHost(
            target,
            async (sm, args) => {
                // private: the slashes this node's event pipeline handled
                const handled = () => [
                    ...sm.eventSyncService["getHandledSlashes"](
                        sm.channelId
                    ).keys()
                ];
                const before = handled();
                const changed = await sm.eventSyncService.recoverOnChainSlashes(
                    sm.channelId
                );
                const after = handled();
                const repeated =
                    await sm.eventSyncService.recoverOnChainSlashes(
                        sm.channelId
                    );
                return {
                    before,
                    changed,
                    after,
                    repeated,
                    earlier:
                        await sm.stateChannelManagerContract.getOnChainSlashedParticipantsUpToTimestamp(
                            sm.channelId,
                            args.timestamp - 1
                        ),
                    at: await sm.stateChannelManagerContract.getOnChainSlashedParticipantsUpToTimestamp(
                        sm.channelId,
                        args.timestamp
                    )
                };
            },
            { timestamp }
        );
        expect(result.before).to.not.include(spammer.address);
        expect(result.changed).to.equal(true);
        expect(result.after).to.include(spammer.address);
        expect(result.repeated).to.equal(false);
        expect(result.earlier).to.not.include(spammer.address);
        expect(
            result.at.filter((address) => address === spammer.address)
        ).to.have.length(1);
    } finally {
        await dropped.release();
        for (const peer of h.getActiveHonestPeers())
            await h.control(peer).stub.restoreReductionTasks(true).request();
    }
}

/** What the peer holds about the slash of `address`, next to the chain's set. */
async function readSlashView(
    h: MathPeerTestHarness,
    peerIndex: number,
    address: string
) {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => ({
            // private: the slashes this node's event pipeline handled
            handled: [
                ...sm.eventSyncService["getHandledSlashes"](sm.channelId).keys()
            ] as string[],
            eligibility: sm.membershipService.getCachedSourceEligibility(
                args.address
            ),
            onChain: (
                await sm.stateChannelManagerContract.getOnChainSlashedParticipants(
                    sm.channelId
                )
            ).map(String)
        }),
        { address }
    );
}

/**
 * The target recovers the lost slash, then the peers reduce the spam fork away
 * and adopt the reduced fork on chain: the spammer is out of the channel and
 * the chain still records its slash.
 */
async function evictSpammerAfterRecoveredSlash(
    h: MathPeerTestHarness,
    whileSpammerIsMember?: () => Promise<void>
) {
    const { forkId, spammer, target, dropped } =
        await killSpammerWhileTargetLosesSlashLogs(h, whileSpammerIsMember);
    try {
        expect(
            (await readSlashView(h, target.index, spammer.address)).handled
        ).to.not.include(spammer.address);
        await h.execOnHost(target, (sm) =>
            sm.eventSyncService.recoverOnChainSlashes(sm.channelId)
        );

        // an honest peer adds its dispute to the window, so the fork is reduced
        const honest = h.getActiveHonestPeers();
        await h.dispute.restoreDisputeInitiation(
            honest.map((peer) => peer.index)
        );
        await h.execOnHost(honest[honest.length - 1]!, (sm) =>
            sm.disputeManager.dispute(sm.forkId)
        );
        for (const peer of honest)
            await h.control(peer).stub.restoreReductionTasks(true).request();
        await h.dispute.resolveDisputeWait({ forkId });
        // the peers' adoption post moves the chain to the reduced fork
        await h.assert.sync.onChainSnapshotAndPeersSameForkWait();
    } finally {
        await dropped.release();
    }
    const view = await readSlashView(h, target.index, spammer.address);
    expect(view.handled).to.include(spammer.address);
    expect(view.onChain).to.include(spammer.address);
    return { spammer, target };
}

type SlashEventName = "ChainSlashed" | "DisputeKilled";

/** The peer's event pipeline gets the chain's first `eventName` log again, as a late or repeated delivery. */
async function deliverFirstSlashLog(
    h: MathPeerTestHarness,
    peerIndex: number,
    eventName: SlashEventName
): Promise<void> {
    await h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const contract = sm.stateChannelManagerContract;
            const [log] = await contract.queryFilter(
                args.eventName === "ChainSlashed"
                    ? contract.filters.ChainSlashed(sm.channelId)
                    : contract.filters.DisputeKilled(sm.channelId)
            );
            await sm.eventSyncService.scheduleLog(log);
        },
        { eventName }
    );
}

async function expectRejoinedPlayerNotSlashed(
    h: MathPeerTestHarness,
    peerIndex: number,
    address: string
): Promise<void> {
    const view = await readSlashView(h, peerIndex, address);
    expect(view.onChain).to.not.include(address);
    expect(view.handled).to.not.include(address);
    expect(view.eligibility).to.equal(SourceEligibility.ELIGIBLE);
}

/**
 * A same-fork snapshot on the successor clears the channel's storage. The
 * target keeps the slash it handled, and a later recovery finds nothing new.
 */
export async function assertHandledSlashesKeptWithStorageCleared(
    h: MathPeerTestHarness
): Promise<void> {
    const { spammer, target } = await evictSpammerAfterRecoveredSlash(h);
    await h.transition.advanceState({ count: 2, waitForFinalization: true });
    const posted = await h.transition.postSnapshotWait();
    expect(posted, "the same-fork snapshot post must land").to.not.equal(
        undefined
    );
    await h.event.waitForPeers("onChannelStorageCleared", [target.index], 1, {
        mode: "atLeast"
    });

    const view = await readSlashView(h, target.index, spammer.address);
    expect(view.onChain, "the spammer left the channel").to.deep.equal([]);
    expect(view.handled).to.deep.equal([spammer.address]);
    expect(view.eligibility).to.equal(SourceEligibility.SLASHED);
    expect(
        await h.execOnHost(target, (sm) =>
            sm.eventSyncService.recoverOnChainSlashes(sm.channelId)
        )
    ).to.equal(false);
}

/** The evicted spammer joins again: the chain and the target drop its old slash. */
export async function assertRejoinDropsOldSlash(
    h: MathPeerTestHarness
): Promise<void> {
    const { spammer, target } = await evictSpammerAfterRecoveredSlash(h);
    await h.join.forceInboundJoinWait({ participant: spammer.address });

    const view = await readSlashView(h, target.index, spammer.address);
    expect(view.onChain).to.deep.equal([]);
    expect(view.handled).to.deep.equal([]);
    expect(view.eligibility).to.equal(SourceEligibility.ELIGIBLE);
}

/** The target handles the old slash log after the rejoin's JOIN: the JOIN is newer, so the slash stays dropped. */
export async function assertOlderSlashAfterRejoinStaysDropped(
    h: MathPeerTestHarness,
    eventName: SlashEventName
): Promise<void> {
    const { spammer, target } = await evictSpammerAfterRecoveredSlash(h);
    await h.join.forceInboundJoinWait({ participant: spammer.address });
    await expectRejoinedPlayerNotSlashed(h, target.index, spammer.address);

    await deliverFirstSlashLog(h, target.index, eventName);

    await expectRejoinedPlayerNotSlashed(h, target.index, spammer.address);
    expect(
        await h.channelManager.isForkDisputed(h.channelId, h.activeForkId!),
        "no dispute over a slash the chain dropped"
    ).to.equal(false);
}

/**
 * After the rejoin another player is slashed and the target loses those logs.
 * The recovery adds the new offender only.
 */
export async function assertRecoveryAfterRejoinAddsOnlyTheNewSlash(
    h: MathPeerTestHarness
): Promise<void> {
    const { spammer, target } = await evictSpammerAfterRecoveredSlash(h);
    await h.transition.advanceState({ count: 2, waitForFinalization: true });
    await h.dispute.suppressDisputeInitiation(h.peers.map((p) => p.index));
    await h.join.forceInboundJoinWait({ participant: spammer.address });
    const offender = h
        .getActiveHonestPeers()
        .find((peer) => peer.index !== target.index)!;
    const dropped = await h.rpcStub.dropSlashLogs(target.index);
    try {
        await slashByRejectedProof(h, offender.index);
        await dropped.waitUntilDropped();
    } finally {
        // the stub loses the first delivery of every slash log, a recovered one too
        await dropped.release();
    }
    const headBlock = await h.provider.getBlockNumber();
    const recovered = await h.execOnHost(
        target,
        async (sm, args) => {
            // private: the search covers the whole chain, the old slash log included
            sm.eventSyncService["getBlockSpan"] = () => args.headBlock;
            return sm.eventSyncService.recoverOnChainSlashes(sm.channelId);
        },
        { headBlock }
    );
    expect(recovered).to.equal(true);

    expect(
        (await readSlashView(h, target.index, offender.address)).handled
    ).to.deep.equal([offender.address]);
    await expectRejoinedPlayerNotSlashed(h, target.index, spammer.address);
}

/**
 * A membership read pinned before the rejoin answers after the target handled
 * the JOIN: its slash set is older than the JOIN, so the slash stays dropped
 * and the refresh still succeeds.
 */
export async function assertMembershipReadBeforeRejoinKeepsSlashDropped(
    h: MathPeerTestHarness
): Promise<void> {
    const { spammer, target } = await evictSpammerAfterRecoveredSlash(h);
    const pinnedBlock = await h.provider.getBlockNumber();
    await h.join.forceInboundJoinWait({ participant: spammer.address });

    const result = await h.execOnHost(
        target,
        async (sm, args) => {
            const service = sm.eventSyncService;
            const provider = sm.stateChannelManagerContract.runner!.provider!;
            const getBlock = provider.getBlock.bind(provider);
            // the head the read pinned before the JOIN landed
            provider.getBlock = (tag, prefetch) =>
                getBlock(tag === "latest" ? args.pinnedBlock : tag, prefetch);
            try {
                const { slashed } = await service.readPinnedChainMembership(
                    sm.channelId
                );
                return {
                    slashed: slashed as string[],
                    refreshed:
                        await sm.membershipService.refreshOnChainEligibility()
                };
            } finally {
                provider.getBlock = getBlock;
            }
        },
        { pinnedBlock }
    );

    expect(result.slashed).to.deep.equal([spammer.address]);
    expect(result.refreshed).to.equal(true);
    await expectRejoinedPlayerNotSlashed(h, target.index, spammer.address);
}

/**
 * The spammer rejoins and is slashed again. The target handles the new slash
 * first, then the old one, then the JOIN between them: the new slash stays.
 */
export async function assertNewestOfTwoSlashesSurvivesLateJoin(
    h: MathPeerTestHarness
): Promise<void> {
    const { spammer, target } = await evictSpammerAfterRecoveredSlash(h);
    await h.transition.advanceState({ count: 2, waitForFinalization: true });
    await h.dispute.suppressDisputeInitiation(h.peers.map((p) => p.index));
    const release = await h.rpcStub.holdContractLogs(target.index);
    await h.join.forceInboundJoinWait({
        participant: spammer.address,
        observePeerIndices: h
            .getActiveHonestPeers()
            .map((peer) => peer.index)
            .filter((index) => index !== target.index)
    });
    await slashByRejectedProof(h, spammer.index);

    expect(await release(["ChainSlashed"])).to.deep.equal([]);
    await deliverFirstSlashLog(h, target.index, "ChainSlashed");
    expect(await release(["ChainSlashed"])).to.deep.equal([]);
    expect(await release()).to.deep.equal([]);

    const view = await readSlashView(h, target.index, spammer.address);
    expect(view.onChain).to.deep.equal([spammer.address]);
    expect(view.handled).to.deep.equal([spammer.address]);
    expect(view.eligibility).to.equal(SourceEligibility.SLASHED);
}

/**
 * Peer 1 tops up and is slashed afterwards. Peer 0 handles the slash first and
 * the older JOIN log last: the slash is newer, so it stays.
 */
export async function assertOlderJoinKeepsNewerSlash(
    h: MathPeerTestHarness
): Promise<void> {
    await h.lifecycle.start(3, 2);
    await h.dispute.suppressDisputeInitiation(h.peers.map((p) => p.index));
    const target = h.getPeer(0);
    const offender = h.getPeer(1);
    const release = await h.rpcStub.holdContractLogs(target.index);
    await h.join.forceInboundJoinWait({
        participant: offender.address,
        observePeerIndices: [1, 2]
    });
    await slashByRejectedProof(h, offender.index);

    expect(await release(["ChainSlashed"])).to.deep.equal([]);
    expect(
        (await readSlashView(h, target.index, offender.address)).handled
    ).to.deep.equal([offender.address]);
    expect(await release()).to.deep.equal([]);

    const view = await readSlashView(h, target.index, offender.address);
    expect(view.onChain).to.deep.equal([offender.address]);
    expect(view.handled).to.deep.equal([offender.address]);
    expect(view.eligibility).to.equal(SourceEligibility.SLASHED);
}

/**
 * Peer 1 is slashed and peer 2's dispute lists that slash. A snapshot that
 * clears the channel's storage lands before the dispute does: the slash stays,
 * the dispute stands, and only peer 1 is removed.
 */
export async function assertSnapshotBeforeDisputeKeepsListedSlash(
    h: MathPeerTestHarness
): Promise<void> {
    await h.lifecycle.start(4, 4);
    const forkId = h.activeForkId!;
    const offender = h.getPeer(1);
    const disputer = h.getPeer(2);
    await h.dispute.suppressDisputeInitiation(h.peers.map((p) => p.index));
    await slashByRejectedProof(h, offender.index);
    // the slash handler disputes too: once initiation is restored it would queue
    // behind the held dispute and keep the snapshot's block unprocessed
    await h.event.waitForPeers("onChainSlashed", [disputer.index], 1);
    await h.event.settleContractEvents(disputer.index);

    const recording = await h.rpcStub.recordDisputeSubmissions(disputer.index, {
        hold: true,
        forward: true
    });
    const disputed = h.rpcStub.restoreDisputeInitiationAndDispute(
        disputer.index,
        forkId
    );
    // awaited below; keeps a failure from being an unhandled rejection meanwhile
    disputed.catch(() => {});
    try {
        await recording.waitUntilHeld();
        const [submission] = await recording.submissions();
        expect(
            Codec.decode(submission.encodedDispute, Type.Dispute).input
                .onChainSlashes
        ).to.deep.equal([offender.address]);

        expect(
            await h.transition.postSnapshotWait({ peerIndex: 0 }),
            "the snapshot must land before the dispute"
        ).to.not.equal(undefined);
        expect(
            await h.channelManager.queryFilter(
                h.channelManager.filters.ChannelStorageCleared(h.channelId)
            )
        ).to.have.length(1);
        await h.assert.dispute.slashedOnChainExactly([offender.address]);
    } finally {
        await recording.release();
    }
    await disputed;
    await h.dispute.resolveDisputeWait({ forkId });

    await h.assert.dispute.slashedOnChainExactly([offender.address]);
    expect(
        await h.channelManager.queryFilter(
            h.channelManager.filters.DisputeKilled(h.channelId)
        ),
        "the honest dispute stands"
    ).to.have.length(0);
    // the peers' adoption post moves the chain to the reduced fork
    await h.assert.sync.onChainSnapshotAndPeersSameForkWait();
    expect(
        (await h.channelManager.getParticipants(h.channelId)).map(String)
    ).to.have.members(
        h.peers
            .filter((peer) => peer.index !== offender.index)
            .map((peer) => peer.address)
    );
}

/**
 * The spammer presigns its own join while it is still a member. After its
 * slash and eviction the join countersigned before them admits no one, and
 * the chain keeps the slash.
 */
export async function assertJoinPresignedBeforeEvictionAdmitsNoOne(
    h: MathPeerTestHarness
): Promise<void> {
    // stageUnkilledSpamDispute's default spammer; the peers exist once the hook runs
    const spammerIndex = 1;
    let presigned: PresignedJoin | undefined;
    const { spammer, target } = await evictSpammerAfterRecoveredSlash(
        h,
        async () => {
            presigned = await presignOwnJoinWhileMember(
                h,
                h.getPeer(spammerIndex)
            );
        }
    );
    expect(spammer.index).to.equal(spammerIndex);
    if (!presigned) throw new Error("the join was not presigned");
    await assertPresignedJoinAdmitsNoOne(h, spammer, presigned);
    expect(
        (await readSlashView(h, target.index, spammer.address)).onChain
    ).to.include(spammer.address);
}
