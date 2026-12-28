// @spec-test-coverage-ignore: shared staging and observation of dispute rounds, exercised by the final dispute declarations
import { commitmentOf, latestProofBlock } from "./DisputeWindowWorkflowStaging";
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import {
    addFreshSpectator,
    joinAsPendingParticipant,
    waitForChainInboundHead
} from "./OlderDisputeStaging";
import { recordSelfSlashOnChain } from "./RetainedSlashStaging";
import { Status } from "@/types";
import type { Address, ForkId, Hash } from "@/types/types";
import { Codec, SignatureUtils, Type } from "@/utils";
import { compareAddresses } from "@/utils/address";
import { decodeMathState } from "@test/utils/mathHarnessAbi";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** Every committed dispute of `forkId`, in chain order. */
export async function disputeLogs(h: MathPeerTestHarness, forkId: ForkId) {
    const manager = h.channelManager;
    const logs = [
        ...(await manager.queryFilter(
            manager.filters.DisputeCommitted(h.channelId)
        )),
        ...(await manager.queryFilter(
            manager.filters.DisputeCommittedWithAuditingData(h.channelId)
        ))
    ];
    return logs
        .map((log) => {
            const { signedDispute, signatures } = log.args.disputeConfirmation;
            const dispute = Codec.decode(
                signedDispute.encodedDispute,
                Type.Dispute
            );
            return {
                dispute,
                commitment: commitmentOf(dispute),
                isFinal: log.args.isFinal,
                signers: [signedDispute.signature, ...signatures].map(
                    (signature) =>
                        SignatureUtils.getSignerAddress(
                            signedDispute.encodedDispute,
                            signature
                        )
                ),
                transactionHash: log.transactionHash,
                order: log.blockNumber * 1000 + log.index
            };
        })
        .filter(({ dispute }) => dispute.input.forkId === forkId)
        .sort((a, b) => a.order - b.order);
}

/**
 * Neither its wait for signatures nor its chain point makes a member upload
 * its own dispute while the members negotiate, however slow the machine is.
 */
export async function waitForSignaturesOnly(
    h: MathPeerTestHarness
): Promise<void> {
    for (const { index } of h.peers)
        for (const name of [
            "dispute agreement wait",
            "dispute agreement fallback",
            "frozen writer's chain point"
        ])
            await h.rpcStub.holdScheduledTasks(index, name);
}

/** The one final dispute of `forkId`, once it is on chain. */
export async function waitForFinalDispute(
    h: MathPeerTestHarness,
    forkId: ForkId
) {
    const findFinals = async () =>
        (await disputeLogs(h, forkId)).filter(({ isFinal }) => isFinal);
    await waitFor(
        async () => (await findFinals()).length > 0,
        h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
    );
    const finals = await findFinals();
    expect(finals).to.have.length(1);
    return finals[0];
}

/** `seated` left `forkId` for one common fork that seats exactly them, and only `slashed` were slashed. */
export async function expectSettled(
    h: MathPeerTestHarness,
    forkId: ForkId,
    { seated, slashed = [] }: { seated: Peer[]; slashed?: Address[] }
): Promise<void> {
    const forkOf = (peer: Peer) => h.execOnHost(peer, (sm) => sm.forkId);
    await waitFor(
        async () => {
            const forks = await Promise.all(seated.map(forkOf));
            return forks.every((fork) => fork !== forkId && fork === forks[0]);
        },
        h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
    );
    for (const peer of seated) {
        const participants = await h.execOnHost(peer, (sm) =>
            sm.getParticipantsCurrent()
        );
        expect(participants).to.have.members(
            seated.map(({ address }) => address)
        );
    }
    // the chain follows: the reduced fork's snapshot pays the removed members
    const reducedForkId = await forkOf(seated[0]);
    await waitFor(
        async () =>
            (await h.channelManager.getStateSnapshot(h.channelId)).forkId ===
            reducedForkId,
        h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
    );
    const onChainSlashes = await h
        .control(seated[0])
        .query.getOnChainSlashedParticipants()
        .request();
    expect(onChainSlashes).to.have.members(slashed);
}

/** `peers` in ascending address order: the first one authors the base view when all hold the same block. */
export function byAddress(peers: Peer[]): Peer[] {
    return [...peers].sort((a, b) => compareAddresses(a.address, b.address));
}

/** `peer` sends no complete final dispute: it only waits for another member's. */
export function withholdFinalUpload(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<void> {
    return h.execOnHost(
        peer,
        (sm, args) => {
            const manager = sm.disputeManager;
            const upload = manager.uploadFinal.bind(manager);
            manager.uploadFinal = async (final) => {
                await sm.p2pManager.localRpc.disputeAgreementService.waitForFinalOnChain(
                    sm.forkId,
                    args.timeoutMs
                );
                return upload(final);
            };
        },
        { timeoutMs: h.event.protocolEventTimeoutMs() }
    );
}

/** Holds the final uploads of `peer` until the returned release; `isHeld` tells whether one waits. */
export async function holdFinalUpload(h: MathPeerTestHarness, peer: Peer) {
    await h.execOnHost(peer, (sm) => {
        const manager = sm.disputeManager;
        const upload = manager.uploadFinal.bind(manager);
        const gate = new Promise<void>((resolve) =>
            Reflect.set(sm, "releaseFinalUpload", resolve)
        );
        manager.uploadFinal = async (final) => {
            Reflect.set(sm, "isFinalUploadHeld", true);
            await gate;
            return upload(final);
        };
    });
    return {
        waitUntilHeld: () =>
            waitFor(
                () =>
                    h.execOnHost(
                        peer,
                        (sm) => Reflect.get(sm, "isFinalUploadHeld") === true
                    ),
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
            ),
        release: () =>
            h.execOnHost(peer, (sm) => {
                Reflect.get(sm, "releaseFinalUpload")();
            })
    };
}

/** `peer` signs merged disputes that list its own leave whatever the views say. */
export function breakMergeRule(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<void> {
    return h.execOnHost(peer, (sm) => {
        const builder = sm.disputeManager.disputeBuilder;
        const build = builder.buildMerged.bind(builder);
        builder.buildMerged = (forkId, views, committed) =>
            build(
                forkId,
                views.map((view) => ({
                    ...view,
                    input: {
                        ...view.input,
                        selfRemovals: [sm.signerAddress]
                    }
                })),
                committed
            );
    });
}

/** `peer` shares its view but refuses every merged dispute. */
export function signNothing(h: MathPeerTestHarness, peer: Peer): Promise<void> {
    return h.execOnHost(peer, (sm) => {
        sm.disputeManager.commitToMerged = async () => ({
            reason: "this peer signs nothing"
        });
    });
}

/** The outcome `peer` committed to on `forkId`, or null. */
export function signedOutcomeOf(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId
) {
    return h.execOnHost(
        peer,
        (sm, args) => sm.storage.disputes.getSignedOutcome(args.forkId) ?? null,
        { forkId }
    );
}

/** Whether `peer` committed to an outcome of `forkId`. */
export async function hasSigned(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId
): Promise<boolean> {
    return (await signedOutcomeOf(h, peer, forkId)) !== null;
}

/** Whether the proof of `forkId` on `peer` is frozen, and at which height. */
export function frozenAt(h: MathPeerTestHarness, peer: Peer, forkId: ForkId) {
    return h.execOnHost(
        peer,
        (sm, args) => ({
            isFrozen: sm.storage.disputes.didIDispute(args.forkId),
            height: sm.stateProof.getTip(args.forkId)?.block.height
        }),
        { forkId }
    );
}

export function leaveByDispute(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId
): Promise<unknown> {
    return h
        .control(peer)
        .dispute.startSelfRemovalDispute(forkId)
        .request({ timeoutMs: h.event.hostExecTimeoutMs() });
}

/** What the channel paid out so far. */
export async function totalWithdrawn(h: MathPeerTestHarness): Promise<bigint> {
    const updates = await h.channelManager.queryFilter(
        h.channelManager.filters.WithdrawalsUpdated(h.channelId)
    );
    return updates.at(-1)?.args.totalWithdrawals.amount ?? 0n;
}

/** `peer` uploads the dispute it would build now, as an ordinary one. */
export async function postOwnDispute(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId
) {
    await h.tamper.postTamperedDispute(peer.index, () => undefined, {
        markMalicious: false
    });
    const own = (await disputeLogs(h, forkId)).find(
        ({ dispute, isFinal }) =>
            !isFinal && dispute.input.disputer === peer.address
    );
    if (!own) throw new Error("The ordinary dispute is not on chain");
    return own;
}

/** Holds the dispute audits of `peer` until the returned release. */
export async function holdDisputeAudits(h: MathPeerTestHarness, peer: Peer) {
    await h.execOnHost(peer, (sm) => {
        const validation = sm.disputeValidationService;
        const audit = validation.audit.bind(validation);
        const gate = new Promise<void>((resolve) =>
            Reflect.set(sm, "releaseDisputeAudits", resolve)
        );
        Reflect.set(sm, "heldDisputeAudits", 0);
        Reflect.set(sm, "doneDisputeAudits", 0);
        const count = (key: string) =>
            Reflect.set(sm, key, Number(Reflect.get(sm, key)) + 1);
        validation.audit = async (...args) => {
            count("heldDisputeAudits");
            await gate;
            const isValid = await audit(...args);
            Reflect.set(sm, "heldAuditVerdict", isValid);
            count("doneDisputeAudits");
            return isValid;
        };
    });
    const waitForCount = (key: string) =>
        waitFor(
            async () =>
                (await h.execOnHost(
                    peer,
                    (sm, args) => Number(Reflect.get(sm, args.key)),
                    { key }
                )) > 0,
            h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
        );
    return {
        waitUntilHeld: () => waitForCount("heldDisputeAudits"),
        release: () =>
            h.execOnHost(peer, (sm) => {
                Reflect.get(sm, "releaseDisputeAudits")();
            }),
        /** The verdict of the held audit, once it ended. */
        verdict: async () => {
            await waitForCount("doneDisputeAudits");
            return h.execOnHost(
                peer,
                (sm) => Reflect.get(sm, "heldAuditVerdict") === true
            );
        }
    };
}

/** How many disputes `peer` keeps a fraud proof against, once its dispute events are handled. */
export async function storedDisputeProofs(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<number> {
    await waitFor(
        () =>
            h.execOnHost(
                peer,
                (sm) => sm.eventHandler["disputeHandlingPromises"].size === 0
            ),
        h.event.protocolEventTimeoutMs()
    );
    return h.execOnHost(
        peer,
        (sm) => sm.storage.disputeFraudProofs.getDisputeFraudProofs().length
    );
}

/** Three members, and a fourth whose join is on chain and in no block. */
export async function stagePendingJoiner(h: MathPeerTestHarness) {
    await h.lifecycle.start(3, 2, { isCosigned: true });
    const forkId = h.activeForkId!;
    const joiner = h.getPeer(
        await addFreshSpectator(h, { authoringPeerIndices: [0, 1, 2] })
    );
    for (const { index } of h.peers)
        await h.byzantine.stubPendingInboundInclusion(index);
    await joinAsPendingParticipant(h, joiner.index, [0, 1, 2]);
    await waitForChainInboundHead(
        h,
        h.peers.map(({ index }) => index)
    );
    return { h, forkId, joiner, members: h.peers.slice(0, 3) };
}

/** Members, and a newcomer that an off-chain insertion seats while the snapshot that lists it is held. */
export async function stageUnpublishedMember(
    h: MathPeerTestHarness,
    memberCount: number
) {
    await h.lifecycle.start(memberCount, 1, {
        maxChannelParticipants: memberCount + 1,
        isCosigned: true
    });
    const members = h.peers.slice(0, memberCount);
    const forkId = h.activeForkId!;
    const { peer } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: members.map(({ index }) => index),
        minimumBlocks: 2,
        maximumBlocks: 20
    });
    await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
    const newcomer = h.getPeer(peer.index);
    const publication = await h.rpcStub.holdSnapshotPostSend(newcomer.index);
    const everyone = h.peers.map(({ index }) => index);
    await h.transition.insertParticipantOffChain(newcomer.address, 5n, {
        waitForPeers: everyone,
        waitForFinalization: true
    });
    if ((await h.query.getNextPeerToWrite()).index === newcomer.index)
        await h.transition.increment(1, {
            waitForPeers: everyone,
            waitForFinalization: true
        });
    expect(
        await h.channelManager.getOnChainThresholdSet(h.channelId),
        "premise - the chain does not list the newcomer"
    ).to.not.include(newcomer.address);
    return {
        members,
        newcomer,
        forkId,
        releasePublication: publication.release
    };
}

/**
 * Four members, and a newcomer that an off-chain insertion seats while no
 * snapshot on chain lists it. A member double-signs the last block; the
 * complete final dispute of the others is held on each of them. With
 * `isLastBlockWithheld` the newcomer never got that block, on chain neither.
 */
export async function stageFinalOverUnpublishedMember(
    h: MathPeerTestHarness,
    { isLastBlockWithheld }: { isLastBlockWithheld: boolean }
) {
    const { members, newcomer, forkId, releasePublication } =
        await stageUnpublishedMember(h, 4);
    await waitForSignaturesOnly(h);
    const everyone = h.peers.map(({ index }) => index);
    const cheater = h.getPeer((await h.query.getNextPeerToWrite()).index);
    const honest = members.filter(({ index }) => index !== cheater.index);
    let restoreIntake: (() => Promise<void>) | undefined;
    if (isLastBlockWithheld) {
        for (const { index } of members)
            await h.rpcStub.holdScheduledTasks(index, "maybePostBlockOnChain");
        restoreIntake = await h.rpcStub.dropNetworkConfirmations(
            newcomer.index
        );
    }
    await h.transition.increment(1, {
        waitForPeers: isLastBlockWithheld
            ? members.map(({ index }) => index)
            : everyone,
        waitForFinalization: !isLastBlockWithheld
    });
    const holds = await Promise.all(
        honest.map((peer) => holdFinalUpload(h, peer))
    );
    await h.byzantine.submitDoubleSignBlock(cheater.index);
    for (const hold of holds) await hold.waitUntilHeld();
    await restoreIntake?.();
    return {
        forkId,
        cheater,
        honest,
        newcomer,
        lastHeight: (await frozenAt(h, honest[0], forkId)).height!,
        releaseFinal: async () => {
            for (const hold of holds) await hold.release();
        },
        releasePublication
    };
}

/** The held final dispute goes to the chain alone: the newcomer follows it, and all remaining members write on the successor. */
export async function expectUnpublishedMemberFollows(
    h: MathPeerTestHarness,
    staged: Awaited<ReturnType<typeof stageFinalOverUnpublishedMember>>
): Promise<void> {
    const { forkId, cheater, honest, newcomer } = staged;
    await staged.releaseFinal();

    const final = await waitForFinalDispute(h, forkId);
    expect(final.signers).to.have.members(honest.map(({ address }) => address));
    expect(latestProofBlock(final.dispute).height).to.equal(staged.lastHeight);
    expect(await disputeLogs(h, forkId)).to.have.length(1);
    const seated = [...honest, newcomer];
    await expectSettled(h, forkId, { seated, slashed: [cheater.address] });
    await staged.releasePublication();
    await expectEachWrites(h, seated);
    expect(await h.control(newcomer).query.getStatus().request()).to.equal(
        Status.PARTICIPATING
    );
    expect(newcomer.eventSpies.onAbort?.called ?? false).to.equal(false);
}

/**
 * `offender` double-signs and `cheater` withholds its signature; its slash comes on
 * chain after the others signed. Their final dispute settles the fork without
 * the slash, so the successor still seats `cheater`. `beforeSlash` runs once
 * the others signed.
 */
export async function stageSlashMissedByFinal(
    h: MathPeerTestHarness,
    peerCount: number,
    beforeSlash?: (others: Peer[]) => Promise<void>
) {
    await h.scenario.preDisputeSetup({
        peerCount,
        isCosigned: true
    });
    const forkId = h.activeForkId!;
    const [other, offender, ...last] = h.peers;
    const rest = [other, ...last];
    // never the lowest address: the named disputer must be a member that uploads at once
    const cheater = byAddress(rest).at(-1)!;
    const others = rest.filter((peer) => peer !== cheater);
    const balances = {
        offender: await balancesOf(h, [offender]),
        cheater: await balancesOf(h, [cheater]),
        others: await eachBalanceOf(h, others)
    };
    await signNothing(h, cheater);
    await waitForSignaturesOnly(h);

    await h.byzantine.submitDoubleSignBlock(offender.index);
    await waitFor(
        async () =>
            (
                await Promise.all(
                    others.map((peer) => hasSigned(h, peer, forkId))
                )
            ).every(Boolean),
        h.event.protocolEventTimeoutMs()
    );
    expect(await disputeLogs(h, forkId)).to.deep.equal([]);
    await beforeSlash?.(others);
    await recordSelfSlashOnChain(h, cheater.index);
    return { forkId, offender, cheater, others, balances };
}

/** The fork `peer` installs after `forkId`. */
export async function waitForSuccessor(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId
): Promise<ForkId> {
    const readFork = () => h.execOnHost(peer, (sm) => sm.forkId);
    await waitFor(
        async () => (await readFork()) !== forkId,
        h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
    );
    return readFork();
}

/** Whether `peer` keeps a view of a fork it has not installed yet from each of `senders`. */
export async function keepsEarlyViewsOf(
    h: MathPeerTestHarness,
    peer: Peer,
    senders: Peer[]
): Promise<boolean> {
    const kept = await h.execOnHost(peer, (sm) => [
        ...sm.p2pManager.localRpc.disputeAgreementService["earlyViews"].keys()
    ]);
    return senders.every(({ address }) => kept.includes(address));
}

/** Each of `seated` writes one block of the active fork, which `followers` get too. */
export async function expectEachWrites(
    h: MathPeerTestHarness,
    seated: Peer[],
    followers: Peer[] = []
): Promise<void> {
    const authors: Address[] = [];
    for (const _ of seated) {
        authors.push((await h.query.getNextPeerToWrite()).address);
        await h.transition.increment(1, {
            waitForPeers: [...seated, ...followers].map(({ index }) => index),
            waitForFinalization: true
        });
    }
    expect(authors).to.have.members(seated.map(({ address }) => address));
}

/** Who posted the snapshot of `forkId`, and how many blocks after `transactionHash`. */
export async function snapshotPostAfter(
    h: MathPeerTestHarness,
    forkId: ForkId,
    transactionHash: Hash
) {
    const provider = h.channelManager.runner!.provider!;
    const posts = await h.channelManager.queryFilter(
        h.channelManager.filters.StateSnapshotUpdated(h.channelId)
    );
    const post = posts.find(({ args }) => args.stateSnapshot.forkId === forkId);
    if (!post) throw new Error("The snapshot of the fork is not on chain");
    const [transaction, receipt] = await Promise.all([
        provider.getTransaction(post.transactionHash),
        provider.getTransactionReceipt(String(transactionHash))
    ]);
    return {
        poster: transaction!.from as Address,
        blocksAfter: post.blockNumber - receipt!.blockNumber
    };
}

/** What each of `peers` holds in its own latest state of the channel. */
export function eachBalanceOf(
    h: MathPeerTestHarness,
    peers: Peer[]
): Promise<bigint[]> {
    return Promise.all(peers.map((peer) => balancesOf(h, [peer])));
}

/** What `peers` hold together in the latest state of the channel. */
export async function balancesOf(
    h: MathPeerTestHarness,
    peers: Peer[]
): Promise<bigint> {
    const encodedState = await h.execOnHost(peers[0], (sm) =>
        sm.diamondStateMachine.getState().then(String)
    );
    const { participants, balances } = decodeMathState(encodedState);
    return peers.reduce(
        (total, { address }) => total + balances[participants.indexOf(address)],
        0n
    );
}

/**
 * Holds `peer`'s handling of the first final dispute at the replay of its
 * latest state. The dispute is in storage by then, as the window recovery
 * stores one that no handler kept, so a reduction does not wait for the
 * handler. The release returns once the held handling ended.
 */
export async function holdFinalDisputeReplay(
    h: MathPeerTestHarness,
    peer: Peer
) {
    await h.execOnHost(peer, (sm) => {
        const service = sm.disputeValidationService;
        const handler = sm.eventHandler;
        const handle = handler["handleDisputeCommitted"].bind(handler);
        const replay = service.replayMissingLatestState.bind(service);
        handler["handleDisputeCommitted"] = (...args) => {
            const [, confirmation, , isFinal] = args;
            if (!isFinal) return handle(...args);
            handler["handleDisputeCommitted"] = handle;
            sm.storage.disputes.storeDisputeConfirmation(confirmation);
            service.replayMissingLatestState = async (...replayArgs) => {
                service.replayMissingLatestState = replay;
                await new Promise<void>((resolve) => {
                    Object.assign(service, { releaseReplay: resolve });
                });
                return replay(...replayArgs);
            };
            return handle(...args);
        };
    });
    return () =>
        h.execOnHost(peer, async (sm) => {
            const release: unknown = Reflect.get(
                sm.disputeValidationService,
                "releaseReplay"
            );
            if (typeof release !== "function")
                throw new Error("No replay is held");
            const handling = [
                ...sm.eventHandler["disputeHandlingPromises"].values()
            ];
            release();
            await Promise.all(handling);
        });
}
