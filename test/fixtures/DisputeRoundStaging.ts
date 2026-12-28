// @spec-test-coverage-ignore: shared staging of dispute views and merged disputes, exercised by the dispute round unit declarations
import { waitPastWriterDeadline } from "./AcceptedOwnDisputeStaging";
import { leaveByDispute } from "./CosignedDisputeStaging";
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { BlockOrigin } from "@/storage/QueueStorage";
import type { DisputeView } from "@/types";
import type { Address, Bytes, ForkId, Signature } from "@/types/types";
import { Codec, hash, SignatureUtils, Type } from "@/utils";
import { config } from "@/utils/config";
import { MathTestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import type { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { ethers } from "ethers";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/**
 * Three members after two blocks; the other two answer nothing, so the round
 * of `receiver` stays open with exactly the views the test hands it.
 */
export async function stageRound() {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(3, 2, { isCosigned: true });
    const [receiver, sender, silent] = h.peers;
    await h.dispute.silenceInDisputeRounds([sender.index, silent.index]);
    return { h, receiver, sender, view: await viewOf(h, sender) };
}

/** The slot of `author` in a read round. */
export function slotOf(
    round: Awaited<ReturnType<typeof readRound>>,
    author: Address
) {
    return round.views.find((view) => view.author === author);
}

/** Three members at one block; the first one leaves, so its view has a reason. */
export async function stageLeave(blocks = 2) {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(3, blocks, { isCosigned: true });
    const forkId = h.activeForkId!;
    const [leaver, ...others] = h.peers;
    await h.dispute.silenceInDisputeRounds(h.peers.map(({ index }) => index));
    await h.control(leaver).dispute.setForceExit(true).request();
    const views: DisputeStruct[] = [];
    for (const peer of h.peers) views.push((await viewOf(h, peer)).dispute);
    const merged = (await mergeOn(h, leaver, views))!;
    return { h, forkId, leaver, others, views, merged };
}

/** The view `peer` would share of the active fork now, built without a freeze. */
export async function viewOf(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<DisputeView> {
    const built = await h.control(peer).dispute.buildView().request();
    if (!built) throw new Error("No provable view of the active fork");
    return Codec.decode(built.encodedView, Type.DisputeView);
}

export function encodeView(view: DisputeView): Bytes {
    return Codec.encode(view, Type.DisputeView);
}

/**
 * The view of a member that proves the double signature of `cheater`, which
 * `receiver` does not know; nobody disputes on its own. The proof keeps the
 * last block only, so its author is the one that cheats.
 */
export async function stageSlashView() {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(4, 2, { isCosigned: true });
    const [receiver, cheater, sender, departed] = h.peers;
    const restoreIntake = await h.rpcStub.dropNetworkConfirmations(
        receiver.index
    );
    await h.dispute.suppressDisputeInitiation([0, 1, 2, 3]);
    await h.control(receiver).stub.restoreDisputeInitiation().request();
    await h.byzantine.submitDoubleSignBlock(cheater.index);
    await waitFor(
        async () =>
            (await h
                .control(sender)
                .query.getFraudProofType(cheater.address)
                .request()) !== null,
        h.event.hostExecTimeoutMs()
    );
    const view = await viewOf(h, sender);
    return { h, receiver, cheater, sender, departed, view, restoreIntake };
}

/** A member with a valid view of a block that `receiver` does not hold. */
export async function stageNewerView() {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(3, 2, { isCosigned: true });
    const [receiver, sender, silent] = h.peers;
    await h.dispute.silenceInDisputeRounds([sender.index, silent.index]);
    // a proof is the only source of blocks from here on
    await h.execOnHost(
        receiver,
        (sm, args) => {
            const queue = sm.blockQueueManager;
            const ingest = queue.ingestBlockConfirmation.bind(queue);
            queue.ingestBlockConfirmation = async (confirmation, options) =>
                options.origin === args.proof
                    ? ingest(confirmation, options)
                    : true;
        },
        { proof: BlockOrigin.PROOF }
    );
    await h.transition.advanceState({
        count: 1,
        waitForPeers: [sender.index, silent.index],
        waitForFinalization: false
    });
    return { h, receiver, sender, view: await viewOf(h, sender) };
}

/** The height of the latest block in the proof of `peer`. */
export function tipHeight(h: MathPeerTestHarness, peer: Peer): Promise<number> {
    return h.execOnHost(
        peer,
        (sm) => sm.stateProof.getTip(sm.forkId)!.block.height
    );
}

/** From now on `peer` reads a snapshot of the active fork above its proof on chain. */
export function showNewerChainSnapshot(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<void> {
    return h.execOnHost(peer, (sm) => {
        const manager = sm.agreementManager;
        const read = manager.readChainSnapshot.bind(manager);
        manager.readChainSnapshot = async () => {
            const snapshot = await read();
            Object.defineProperties(snapshot, {
                forkID: { value: sm.forkId },
                blockHeight: {
                    value: sm.stateProof.getTip(sm.forkId)!.block.height + 1
                }
            });
            return snapshot;
        };
    });
}

/** The leavers of each merged dispute `peer` signed in the current round. */
export function signedLeavers(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<string[][]> {
    return h.execOnHost(peer, (sm) =>
        (
            sm.p2pManager.localRpc.disputeAgreementService["round"]?.signed ??
            []
        ).map(({ dispute }) => dispute.input.selfRemovals.map(String))
    );
}

/** Hands `peer` a view of `forkId` as if `sender` had sent it, and waits for its audit. */
export function deliverView(
    h: MathPeerTestHarness,
    peer: Peer,
    sender: Address,
    encodedView: Bytes,
    forkId: ForkId = h.activeForkId!
): Promise<void> {
    return h.execOnHost(
        peer,
        (sm, args) =>
            sm.p2pManager.localRpc.disputeAgreementService.takeView(
                args.sender,
                args.forkId,
                args.encodedView
            ),
        { sender, forkId, encodedView },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
}

/** What `peer` holds of the current round. */
export function readRound(h: MathPeerTestHarness, peer: Peer) {
    return h.execOnHost(peer, (sm) => {
        const round = sm.p2pManager.localRpc.disputeAgreementService["round"];
        return {
            views: [...(round?.views ?? [])].map(([author, view]) => ({
                author,
                sent: view.viewHashes.length,
                isJudged: view.isJudged,
                isValid: view.dispute !== undefined
            })),
            signed: (round?.signed ?? []).map(({ disputeHash }) => disputeHash),
            hasFinal: round?.final !== undefined,
            isAdvancing: round?.isAdvancing ?? false
        };
    });
}

/** The merged dispute `peer` builds of `views` and the window's `committed` disputes. */
export async function mergeOn(
    h: MathPeerTestHarness,
    peer: Peer,
    views: DisputeStruct[],
    committed: DisputeStruct[] = []
): Promise<DisputeStruct | undefined> {
    const encode = (dispute: DisputeStruct) =>
        Codec.encode(dispute, Type.Dispute);
    const merged = await h
        .control(peer)
        .dispute.mergeDisputes(views.map(encode), committed.map(encode))
        .request({ timeoutMs: h.event.hostExecTimeoutMs() });
    return merged
        ? Codec.decode(merged.encodedDispute, Type.Dispute)
        : undefined;
}

/** `peer`'s last check of `merged` before its signature: the refusal, or null once it is committed to it. */
export function commitOn(
    h: MathPeerTestHarness,
    peer: Peer,
    merged: DisputeStruct
) {
    return h
        .control(peer)
        .dispute.commitToMerged(Codec.encode(merged, Type.Dispute))
        .request({ timeoutMs: h.event.hostExecTimeoutMs() });
}

/** `peer`'s part in the dispute of `forkId`. */
export function ownDisputeState(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId
) {
    return h.execOnHost(
        peer,
        (sm, args) => {
            const { disputes } = sm.storage;
            return {
                isFrozen: disputes.didIDispute(args.forkId),
                hasSigned:
                    disputes["ownDisputes"].get(args.forkId)?.hasSigned ??
                    false,
                isAccepted: disputes.isOwnDisputeAccepted(args.forkId),
                signedOutcome: disputes.getSignedOutcome(args.forkId) ?? null
            };
        },
        { forkId }
    );
}

/** Opens the round of the active fork on `peer`, as a first message of it would. */
export function openRound(h: MathPeerTestHarness, peer: Peer): Promise<void> {
    return h.execOnHost(peer, (sm) => {
        sm.p2pManager.localRpc.disputeAgreementService["openRound"](sm.forkId);
    });
}

/** `peer` learns that a final dispute of the active fork is on chain. */
export function seeFinalOnChain(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<void> {
    return h.execOnHost(peer, (sm) =>
        sm.p2pManager.localRpc.disputeAgreementService.onWindowChanged(
            sm.forkId,
            true
        )
    );
}

/** `peer` uploads `merged` with the signature of every peer. */
export async function uploadFinalOn(
    h: MathPeerTestHarness,
    peer: Peer,
    merged: DisputeStruct
) {
    const signed = await Promise.all(
        h.peers.map(({ signer }) => SignatureUtils.signDispute(merged, signer))
    );
    return h
        .control(peer)
        .dispute.uploadFinal(
            Codec.encode(merged, Type.Dispute),
            signed.map(({ signature }) => String(signature))
        )
        .request({ timeoutMs: h.event.hostExecTimeoutMs() });
}

/** `peer` wrote its next block, and nobody else holds it. */
export async function writeHiddenBlock(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<void> {
    await h.rpcStub.dropNetworkConfirmations(peer.index);
    await h.byzantine.stubBroadcast(peer.index);
    await h.transition.advanceState({
        count: 1,
        waitForPeers: [peer.index],
        waitForFinalization: false
    });
}

/** Waits until `peer` signed `count` merged disputes of the current round. */
export function waitForSigned(
    h: MathPeerTestHarness,
    peer: Peer,
    count = 1
): Promise<void> {
    return waitFor(
        async () => (await readRound(h, peer)).signed.length === count,
        h.event.hostExecTimeoutMs()
    );
}

/** How many fraud proofs `peer` keeps against `participant`. */
export function keptProofs(
    h: MathPeerTestHarness,
    peer: Peer,
    participant: Address
): Promise<number> {
    return h.execOnHost(
        peer,
        (sm, args) =>
            sm.storage.fraudProofs.getFraudProofsForParticipant(
                args.participant
            ).length,
        { participant }
    );
}

/**
 * `peer` negotiates on the active fork with a wait of `waitMs`: whether a
 * final dispute settled it, and how long the wait took. With `isForkLeft` the
 * peer leaves the settled fork while it waits.
 */
export function negotiateOn(
    h: MathPeerTestHarness,
    peer: Peer,
    options: { waitMs: number; isForkLeft: boolean }
): Promise<{ isSettled: boolean; elapsedMs: number }> {
    return h.execOnHost(
        peer,
        async (sm, args) => {
            const agreement = sm.p2pManager.localRpc.disputeAgreementService;
            Object.defineProperty(agreement, "agreementTimeMs", {
                value: args.waitMs
            });
            const { forkId } = sm;
            const ours =
                (await sm.disputeManager.disputeBuilder.constructDispute(
                    forkId
                ))!;
            const startedAtMs = Date.now();
            const negotiation = agreement.negotiate(forkId, ours);
            if (args.isForkLeft)
                setTimeout(() => agreement.dropRound(forkId), 200);
            const isSettled = await negotiation;
            return { isSettled, elapsedMs: Date.now() - startedAtMs };
        },
        options,
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
}

/** Every negotiation of `peer` ends at once with the fork settled by a final dispute. */
export function settleNegotiations(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<void> {
    return h.execOnHost(peer, (sm) => {
        sm.p2pManager.localRpc.disputeAgreementService.negotiate = async () =>
            true;
    });
}

/** The chain-point task of `peer` for the active fork runs now. */
export function reachChainPoint(
    h: MathPeerTestHarness,
    peer: Peer,
    options: { isFrozen: boolean }
): Promise<void> {
    return h.execOnHost(
        peer,
        async (sm, args) => {
            sm.storage.disputes.storeDisputedFork(sm.forkId, args.isFrozen);
            await sm.disputeManager["uploadAtChainPoint"](sm.forkId);
        },
        options,
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
}

/**
 * The next of three writers holds a fraud proof and its chain point has
 * passed; the others stay silent, and nobody times it out.
 */
export async function stageFrozenWriter() {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(3, 2, { isCosigned: true });
    for (const { index } of h.peers)
        await h.rpcStub.suppressTimeoutCheck(index);
    const { index: writerIndex } = await h.query.getNextPeerToWrite();
    const writer = h.getPeer(writerIndex);
    const others = h.peers.filter(({ index }) => index !== writer.index);
    await h.dispute.suppressDisputeInitiation(others.map(({ index }) => index));
    await h.dispute.silenceInDisputeRounds(others.map(({ index }) => index));
    // the proof is stored without a dispute of its own
    await h.dispute.suppressDisputeInitiation([writer.index]);
    await h.byzantine.storeInvalidTransitionFraudProof(writer.index);
    await waitPastWriterDeadline(h, writer.index);
    await h.control(writer).stub.restoreDisputeInitiation().request();
    return { h, writer };
}

/**
 * The deadline of a silent writer passed: the view of `sender` with its plain
 * timeout. `beforeDeadline` runs while a post of the writer still counts.
 */
export async function stageTimeoutView(
    beforeDeadline?: (h: MathPeerTestHarness, receiver: Peer) => Promise<void>
) {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(3, 2, { isCosigned: true });
    for (const { index } of h.peers)
        await h.rpcStub.suppressTimeoutCheck(index);
    const { index } = await h.query.getNextPeerToWrite();
    const writer = h.getPeer(index);
    const [receiver, sender] = h.peers.filter((peer) => peer !== writer);
    await h.dispute.suppressDisputeInitiation([sender.index, writer.index]);
    await beforeDeadline?.(h, receiver);
    await waitPastWriterDeadline(h, sender.index);
    const forkId = h.activeForkId!;
    await h
        .control(sender)
        .dispute.plantFreshTimeout(forkId, writer.address)
        .request();
    const view = await viewOf(h, sender);
    // the audit judges the timeout at the time of the chain's latest block
    await waitFor(
        async () =>
            (await h.provider.getBlock("latest"))!.timestamp >
            Number(view.dispute.input.timeout.minTimeStamp),
        h.event.protocolEventTimeoutMs()
    );
    return { h, forkId, receiver, sender, writer, view };
}

/** `peer` takes part in rounds but starts no dispute of its own, so its view stays the one it answered with. */
export function keepToAnswers(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<void> {
    return h.execOnHost(peer, (sm) => {
        sm.disputeManager["attempt"] = async () => undefined;
    });
}

/**
 * A leaving member has not uploaded its dispute; it answered the others'
 * views and signed the merged dispute, and nobody else signs. Its fallback
 * is held.
 */
export async function stageLoneSignature() {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(3, 2, { isCosigned: true });
    const [receiver, ...others] = h.peers;
    await h.dispute.silenceInDisputeRounds(others.map(({ index }) => index));
    await h.control(receiver).dispute.setForceExit(true).request();
    const uploads = await h.rpcStub.recordDisputeSubmissions(receiver.index);
    const fallback = await h.rpcStub.holdScheduledTasks(
        receiver.index,
        "dispute agreement fallback"
    );
    for (const peer of others)
        await deliverView(
            h,
            receiver,
            peer.address,
            encodeView(await viewOf(h, peer))
        );
    await waitForSigned(h, receiver);
    return { h, receiver, uploads, fallback };
}

/** The round of `peer` gets the view and then the signature of every other peer; returns the encoded final dispute. */
export async function completeRound(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<Bytes> {
    const others = h.peers.filter(({ index }) => index !== peer.index);
    for (const other of others)
        await deliverView(
            h,
            peer,
            other.address,
            encodeView(await viewOf(h, other))
        );
    await waitForSigned(h, peer);
    const encodedDispute = await signForOthers(h, peer, 0);
    await waitFor(
        async () => (await readRound(h, peer)).hasFinal,
        h.event.hostExecTimeoutMs()
    );
    return encodedDispute;
}

/** `peer` gets every other peer's signature on the merged dispute it signed as number `index`; returns that dispute. */
export async function signForOthers(
    h: MathPeerTestHarness,
    peer: Peer,
    index: number
): Promise<Bytes> {
    const merged = await h.execOnHost(
        peer,
        (sm, args) => {
            const { encodedDispute, disputeHash } =
                sm.p2pManager.localRpc.disputeAgreementService["round"]!.signed[
                    args.index
                ];
            return { encodedDispute, disputeHash };
        },
        { index }
    );
    const dispute = Codec.decode(merged.encodedDispute, Type.Dispute);
    for (const { address, signer } of h.peers) {
        if (address === peer.address) continue;
        const { signature } = await SignatureUtils.signDispute(dispute, signer);
        await h.execOnHost(
            peer,
            (sm, args) =>
                sm.p2pManager.localRpc.disputeAgreementService.takeSignature(
                    args.sender,
                    sm.forkId,
                    {
                        disputeHash: args.disputeHash,
                        signature: args.signature
                    }
                ),
            {
                sender: address,
                disputeHash: merged.disputeHash,
                signature: String(signature) as Signature
            }
        );
    }
    return merged.encodedDispute;
}

/** Waits until the round of `peer` does not require `member` any more. */
export function waitUntilNotRequired(
    h: MathPeerTestHarness,
    peer: Peer,
    member: Peer
): Promise<void> {
    return waitFor(
        () =>
            h.execOnHost(
                peer,
                async (sm, args) =>
                    !(
                        (await sm.p2pManager.localRpc.disputeAgreementService[
                            "round"
                        ]?.members) ??
                        (await sm.stateChannelManagerContract.getOnChainThresholdSet(
                            sm.channelId
                        ))
                    ).includes(args.member),
                { member: member.address }
            ),
        h.event.protocolEventTimeoutMs()
    );
}

/** Waits until `peer` stored a counter for the dispute of `disputer`. */
export function waitUntilCounterStored(
    h: MathPeerTestHarness,
    peer: Peer,
    disputer: Address
): Promise<void> {
    return waitFor(
        () =>
            h.execOnHost(
                peer,
                (sm, args) =>
                    sm.storage.disputeFraudProofs
                        .getDisputeFraudProofs()
                        .some(
                            ({ dispute }) =>
                                dispute.input.disputer === args.disputer
                        ),
                { disputer }
            ),
        h.event.protocolEventTimeoutMs()
    );
}

/** `peer` applies the counter it stored for the dispute of `disputer`. */
export async function sendStoredKill(
    h: MathPeerTestHarness,
    peer: Peer,
    disputer: Address
): Promise<void> {
    await h.execOnHost(
        peer,
        async (sm, args) => {
            const counter = sm.storage.disputeFraudProofs
                .getDisputeFraudProofs()
                .find(
                    ({ dispute }) => dispute.input.disputer === args.disputer
                );
            if (!counter) throw new Error("The counter is not stored");
            const tx =
                await sm.stateChannelManagerContract.applyDisputeFraudProofs([
                    counter
                ]);
            await tx.wait();
        },
        { disputer },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
}

/** Counts the disputes that are requested of `peer` from now on. */
export async function recordDisputeRequests(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<() => Promise<number>> {
    await h.execOnHost(peer, (sm) => {
        const manager = sm.disputeManager;
        const request = manager.requestDispute.bind(manager);
        Reflect.set(sm, "disputeRequests", 0);
        manager.requestDispute = (...args) => {
            Reflect.set(
                sm,
                "disputeRequests",
                Number(Reflect.get(sm, "disputeRequests")) + 1
            );
            return request(...args);
        };
    });
    return () =>
        h.execOnHost(peer, (sm) => Number(Reflect.get(sm, "disputeRequests")));
}

/**
 * A final dispute removed the leaver; `receiver` has not installed the
 * successor yet, the other two have.
 */
export async function stageHeldSuccessor() {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(4, 2, { isCosigned: true });
    const leftForkId = h.activeForkId!;
    const [leaver, receiver, sender, silent] = h.peers;
    // a timed out writer would start another round
    for (const { index } of h.peers)
        await h.rpcStub.suppressTimeoutCheck(index);
    const oldView = await viewOf(h, sender);
    const install = await h.rpcStub.holdReductionGenesisApplication(
        receiver.index,
        { outcome: "hold", at: "setState" }
    );
    await leaveByDispute(h, leaver, leftForkId);
    await waitFor(
        async () => (await install.entered()) > 0,
        h.event.protocolEventTimeoutMs()
    );
    const forkOf = (peer: Peer) => h.execOnHost(peer, (sm) => sm.forkId);
    await waitFor(
        async () =>
            (await Promise.all([sender, silent].map(forkOf))).every(
                (forkId) => forkId !== leftForkId
            ),
        h.event.protocolEventTimeoutMs()
    );
    await h.dispute.silenceInDisputeRounds([sender.index, silent.index]);
    return {
        h,
        leftForkId,
        successorId: await forkOf(sender),
        receiver,
        sender,
        oldView,
        view: await viewOf(h, sender),
        install
    };
}

/** The fork of the current round of `peer`. */
export function roundFork(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<ForkId | undefined> {
    return h.execOnHost(
        peer,
        (sm) => sm.p2pManager.localRpc.disputeAgreementService["round"]?.forkId
    );
}

/** The receiver leaves and signed the merged dispute of all views; nobody else signed. */
export async function stageSignedRound() {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(3, 2, { isCosigned: true });
    const [receiver, sender, other] = h.peers;
    await h.dispute.silenceInDisputeRounds([sender.index, other.index]);
    await keepToAnswers(h, receiver);
    await h.control(receiver).dispute.setForceExit(true).request();
    for (const peer of [sender, other])
        await deliverView(
            h,
            receiver,
            peer.address,
            encodeView(await viewOf(h, peer))
        );
    await waitForSigned(h, receiver);
    return { h, receiver, sender, other };
}

/** Hands `peer` a signature of `sender` over a dispute nobody merged. */
export async function sendWrongSignature(
    h: MathPeerTestHarness,
    peer: Peer,
    sender: Peer,
    text: string
): Promise<void> {
    await h.execOnHost(
        peer,
        (sm, args) =>
            sm.p2pManager.localRpc.disputeAgreementService.takeSignature(
                args.sender,
                sm.forkId,
                {
                    disputeHash: args.disputeHash,
                    signature: args.signature
                }
            ),
        {
            sender: sender.address,
            disputeHash: hash(ethers.hexlify(ethers.toUtf8Bytes(text))),
            signature: (await sender.signer.signMessage(text)) as Signature
        }
    );
}

/** How many signatures the round of `peer` holds of each member. */
export function signatureCounts(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<{ [signer: string]: number }> {
    return h.execOnHost(peer, (sm) =>
        Object.fromEntries(
            [
                ...sm.p2pManager.localRpc.disputeAgreementService["round"]!
                    .signatures
            ].map(([signer, signatures]) => [signer, signatures.length])
        )
    );
}

/** The views `peer` keeps for forks it has not installed yet. */
export function earlyViews(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<{ sender: string; encodedView: Bytes }[]> {
    return h.execOnHost(peer, (sm) =>
        [...sm.p2pManager.localRpc.disputeAgreementService["earlyViews"]].map(
            ([sender, { encodedView }]) => ({
                sender: String(sender),
                encodedView
            })
        )
    );
}

/** How often `peer` reads the chain's members while `sender` hands it 20 views at once. */
export function countMemberReads(
    h: MathPeerTestHarness,
    peer: Peer,
    sender: Address,
    encodedView: Bytes
): Promise<number> {
    return h.execOnHost(
        peer,
        async (sm, args) => {
            const agreement = sm.p2pManager.localRpc.disputeAgreementService;
            const read = agreement["readMembers"].bind(agreement);
            let reads = 0;
            agreement["readMembers"] = () => {
                reads++;
                return read();
            };
            await Promise.all(
                Array.from({ length: 20 }, () =>
                    agreement.takeView(args.sender, sm.forkId, args.encodedView)
                )
            );
            agreement["readMembers"] = read;
            return reads;
        },
        { sender, encodedView }
    );
}

/**
 * `peer` reads the members for a view of `joiner`, whom its round does not
 * list; `slashed` leaves the set before that read returns the older list.
 * Returns the members the round then keeps.
 */
export function membersAfterRacedRead(
    h: MathPeerTestHarness,
    peer: Peer,
    joiner: { address: string; view: DisputeView },
    slashed: string
): Promise<Address[]> {
    return h.execOnHost(
        peer,
        async (sm, args) => {
            const agreement = sm.p2pManager.localRpc.disputeAgreementService;
            const round = agreement["round"]!;
            const read = agreement["readMembers"].bind(agreement);
            const older = await read();
            const without = (address: string) =>
                older.filter((member) => member !== address);
            round.members = Promise.resolve(without(args.joiner));
            const taken = new Promise<void>((resolve, reject) => {
                agreement["readMembers"] = async () => {
                    agreement["readMembers"] = async () =>
                        without(args.slashed);
                    agreement.onMembersChanged();
                    return older;
                };
                agreement
                    .takeView(args.joiner, sm.forkId, args.encodedView)
                    .then(resolve, reject);
            });
            await taken;
            agreement["readMembers"] = read;
            return round.members!;
        },
        {
            joiner: joiner.address,
            slashed,
            encodedView: encodeView(joiner.view)
        }
    );
}

/** `joiner` hands `peer` its view once, while the chain read lacks it; then its join comes. */
export async function sendViewBeforeJoin(
    h: MathPeerTestHarness,
    peer: Peer,
    joiner: Address,
    encodedView: Bytes
): Promise<void> {
    await h.execOnHost(
        peer,
        async (sm, args) => {
            const agreement = sm.p2pManager.localRpc.disputeAgreementService;
            const read = agreement["readMembers"].bind(agreement);
            const readWithout = async () =>
                (await read()).filter((member) => member !== args.joiner);
            agreement["readMembers"] = readWithout;
            const round = agreement["round"];
            if (round) round.members = readWithout();
            await agreement.takeView(args.joiner, sm.forkId, args.encodedView);
            agreement["readMembers"] = read;
            agreement.onMembersChanged();
        },
        { joiner, encodedView }
    );
}

/** `joiner` hands `peer` its view once; its join comes while `peer` reads the members for it. */
export async function sendViewDuringJoin(
    h: MathPeerTestHarness,
    peer: Peer,
    joiner: Address,
    encodedView: Bytes
): Promise<void> {
    await h.execOnHost(
        peer,
        async (sm, args) => {
            const agreement = sm.p2pManager.localRpc.disputeAgreementService;
            const read = agreement["readMembers"].bind(agreement);
            agreement["readMembers"] = async () => {
                agreement["readMembers"] = read;
                const older = (await read()).filter(
                    (member) => member !== args.joiner
                );
                agreement.onMembersChanged();
                return older;
            };
            await agreement.takeView(args.joiner, sm.forkId, args.encodedView);
        },
        { joiner, encodedView }
    );
}

/** The required members `peer`'s round works with. */
export function requiredMembers(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<Address[]> {
    return h.execOnHost(
        peer,
        (sm) =>
            sm.p2pManager.localRpc.disputeAgreementService["round"]!.members!
    );
}

/** How many views of senders that are no members `peer` keeps after one above the size limit, and after more than the channel has seats. */
export async function outsiderViewsKept(
    h: MathPeerTestHarness,
    peer: Peer,
    encodedView: Bytes
) {
    const outsiders = Array.from(
        { length: 40 },
        () => ethers.Wallet.createRandom().address
    );
    return h.execOnHost(
        peer,
        async (sm, args) => {
            const agreement = sm.p2pManager.localRpc.disputeAgreementService;
            const countKept = () =>
                [...agreement["round"]!.outsiders.values()].filter(
                    (view) => view !== undefined
                ).length;
            await agreement.takeView(
                args.outsiders[0],
                sm.forkId,
                args.tooLarge
            );
            const afterTooLarge = countKept();
            for (const outsider of args.outsiders)
                await agreement.takeView(outsider, sm.forkId, args.encodedView);
            const afterMany = countKept();
            // a sender that is kept already replaces its view, also when full
            await agreement.takeView(args.outsiders[0], sm.forkId, "0x01");
            return {
                afterTooLarge,
                sent: args.outsiders.length,
                afterMany,
                isLatestKept:
                    agreement["round"]!.outsiders.get(args.outsiders[0]) ===
                    "0x01",
                afterReplacement: countKept(),
                seats: sm.storage.queues.maxChannelParticipants
            };
        },
        {
            outsiders,
            encodedView,
            tooLarge: ethers.hexlify(
                new Uint8Array(config.MAX_SYNC_ANSWER_BYTES + 1)
            )
        }
    );
}
