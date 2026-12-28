// @spec-test-coverage-ignore: shared staging and observation of dispute rounds, exercised by the final dispute declarations
import { commitmentOf } from "./DisputeWindowWorkflowStaging";
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import {
    addFreshSpectator,
    joinAsPendingParticipant,
    waitForChainInboundHead
} from "./OlderDisputeStaging";
import { compareAddresses } from "@/rpc/network/services/openChannelNegotiation/OpenChannelNegotiationHelpers";
import type { Address, ForkId, Hash } from "@/types/types";
import { Codec, SignatureUtils, Type } from "@/utils";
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
