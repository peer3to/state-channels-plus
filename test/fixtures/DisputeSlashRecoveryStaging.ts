// @spec-test-coverage-ignore: real kill and authoritative event recovery staging
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import {
    type PresignedJoin,
    assertPresignedJoinAdmitsNoOne,
    presignOwnJoinWhileMember
} from "./PresignedJoinStaging";
import {
    DisputeFraudProofType,
    toSolidityDisputeFraudProofType
} from "@/types/sol-enums";
import { Codec, Type, hash } from "@/utils";
import { killSpamDispute } from "@test/fixtures/EvidenceComparisonStaging";
import { MathTestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

type MathTestPeer = MathPeerTestHarness["peers"][number];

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
        await killSpamDispute(h, killer.index, spammer.address, forkId);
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
                slashes: [target.address],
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
        await killSpamDispute(h, killer.index, spammer.address, forkId);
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
            await MathTestSession.settleDetached({
                expectedErrorIncludes: "did not recover the authoritative set"
            });
            expect(
                await h.control(target).stub.getChainLogQueryCount().request()
            ).to.equal(3);
        } finally {
            await h.control(target).stub.restoreChainLogQueries().request();
        }
    } finally {
        await dropped.release();
        // every dispute is killed and ours are suppressed: a reduction run here
        // would wait for a dispute that never comes
        for (const peer of h.getActiveHonestPeers())
            await h.control(peer).stub.dropHeldReductionTasks().request();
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
                    ...sm.eventSyncService["getHandledSlashes"](sm.channelId)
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
        // every dispute is killed and ours are suppressed: a reduction run here
        // would wait for a dispute that never comes
        for (const peer of h.getActiveHonestPeers())
            await h.control(peer).stub.dropHeldReductionTasks().request();
    }
}

/**
 * The target recovers the lost slash, so its handled slashes hold it. The
 * peers then reduce the spam fork away and adopt the reduced fork on chain:
 * the spammer is out of the channel. `afterEviction` runs before the lost
 * slash logs are delivered again.
 */
async function evictSpammerAfterRecoveredSlash(
    h: MathPeerTestHarness,
    afterEviction: (
        spammer: MathTestPeer,
        target: MathTestPeer
    ) => Promise<void>,
    whileSpammerIsMember?: () => Promise<void>
): Promise<void> {
    const { forkId, spammer, target, dropped } =
        await killSpammerWhileTargetLosesSlashLogs(h, whileSpammerIsMember);
    try {
        expect(await readHandledSlashes(h, target)).to.not.include(
            spammer.address
        );
        await h.execOnHost(target, (sm) =>
            sm.eventSyncService.recoverOnChainSlashes(sm.channelId)
        );
        expect(await readHandledSlashes(h, target)).to.include(spammer.address);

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
        await afterEviction(spammer, target);
    } finally {
        await dropped.release();
    }
}

/** The slashes the event pipeline of `peer` handled. */
function readHandledSlashes(
    h: MathPeerTestHarness,
    peer: MathTestPeer
): Promise<string[]> {
    // private: only the event pipeline reads them
    return h.execOnHost(peer, (sm) => [
        ...sm.eventSyncService["getHandledSlashes"](sm.channelId)
    ]);
}

/**
 * After the eviction the peers post a same-fork snapshot on the undisputed
 * successor: the chain clears the channel's storage
 * (`ChannelStorageCleared`) with the removed spammer's record, and the
 * target drops the slash too.
 */
export async function assertHandledSlashesClearedWithStorage(
    h: MathPeerTestHarness
): Promise<void> {
    await evictSpammerAfterRecoveredSlash(h, async (_, target) => {
        await h.transition.advanceState({
            count: 2,
            waitForFinalization: true
        });
        const posted = await h.transition.postSnapshotWait();
        expect(posted, "the same-fork snapshot post must land").to.not.equal(
            undefined
        );

        const cleared = await h.channelManager.queryFilter(
            h.channelManager.filters.ChannelStorageCleared(h.channelId)
        );
        expect(cleared.length).to.be.greaterThan(0);
        await waitFor(
            async () => (await readHandledSlashes(h, target)).length === 0
        );
    });
}

/**
 * The spammer presigns its own join while it is still a member. After its
 * slash and eviction the join countersigned before them admits no one.
 */
export async function assertJoinPresignedBeforeEvictionAdmitsNoOne(
    h: MathPeerTestHarness
): Promise<void> {
    // stageUnkilledSpamDispute's default spammer; the peers exist once the hook runs
    const spammerIndex = 1;
    let presigned: PresignedJoin | undefined;
    await evictSpammerAfterRecoveredSlash(
        h,
        async (spammer) => {
            expect(spammer.index).to.equal(spammerIndex);
            if (!presigned) throw new Error("the join was not presigned");
            await assertPresignedJoinAdmitsNoOne(h, spammer, presigned);
        },
        async () => {
            presigned = await presignOwnJoinWhileMember(
                h,
                h.getPeer(spammerIndex)
            );
        }
    );
}
