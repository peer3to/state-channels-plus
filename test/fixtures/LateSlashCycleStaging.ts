// @spec-test-coverage-ignore: late-slash cycle staging exercised by an explicit E2E-LateSlashCycle declaration
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import type { ForkId } from "@/types/types";
import {
    holdReductions,
    releaseReductions
} from "@test/fixtures/DisputeWindowWorkflowStaging";
import {
    openSelfRemovalDispute,
    reduceWindowOnChain
} from "@test/fixtures/PinnedSyncStaging";
import { recordSelfSlashOnChain } from "@test/fixtures/RetainedSlashStaging";
import { waitFor } from "@test/utils/waitFor";

/** The fork of the chain's snapshot and what the chain paid out so far. */
export type ChainAnchor = {
    forkId: string;
    participants: string[];
    withdrawn: bigint;
};

/** Reads the chain's current {@link ChainAnchor}. */
export async function readChainAnchor(
    h: MathPeerTestHarness
): Promise<ChainAnchor> {
    const snapshot = await h.channelManager.getStateSnapshot(h.channelId);
    const balance = await h.channelManager.getChannelBalance(h.channelId);
    return {
        forkId: snapshot.forkId,
        participants: [...snapshot.snapshotData.participants],
        withdrawn: balance.totalWithdrawals.amount
    };
}

/** The disputed fork, its successor and what each step of the cycle showed. */
export type LateSlashCycle = {
    forkId: ForkId;
    successor: ForkId;
    /** The revert that refused the first reducer's adoption of the successor. */
    adoptionRefusal: string | null;
    anchorAfterRefusal: ChainAnchor;
    /** Both honest peers' uploads against the successor, each held until both were built. */
    uploads: { encodedDispute: string; revert: string | null }[];
    /** Lets every peer reduce the successor's window once its kill period ended; the final fork. */
    reduceAgain: () => Promise<ForkId>;
};

/**
 * Four peers. Peer 1 leaves by its self-removal dispute; peer 2 is slashed
 * on chain after that window's kill period, so the reduction keeps it. Peer
 * 2 itself reduces, disputes nothing, and its adoption post is held once it
 * passed its estimate. The successor's installs find the retained slash:
 * peers 0 and 3 build their disputes of it at the same time and both are
 * sent. The held adoption is sent after them.
 */
export async function stageLateSlashCycle(
    h: MathPeerTestHarness
): Promise<LateSlashCycle> {
    await h.lifecycle.start(4, 0);
    const slashedIndex = 2;
    const honest = [0, 3];
    await h.transition.advanceState({ count: 2 });
    await h.assert.sync.peersInSyncWait();
    const forkId = h.activeForkId!;
    await holdReductions(h);
    for (const { index } of h.peers)
        await h.rpcStub.suppressTimeoutCheck(index);
    await h.dispute.suppressDisputeInitiation([slashedIndex]);
    await openSelfRemovalDispute(h);
    await waitFor(
        async () => (await h.query.killPeriod(forkId)).isExpired,
        h.event.protocolEventTimeoutMs() * 2
    );
    await recordSelfSlashOnChain(h, slashedIndex);

    const adoption = await h.rpcStub.holdSnapshotPostSend(slashedIndex, {
        adoptionOnly: true,
        at: "broadcast"
    });
    const recordings = await Promise.all(
        honest.map((index) =>
            h.rpcStub.recordDisputeSubmissions(index, {
                hold: true,
                forward: true
            })
        )
    );
    await reduceWindowOnChain(h, slashedIndex, forkId);
    const successor = (await h.query.reducedForkOnChain(forkId)) as ForkId;
    await adoption.waitUntilHeld();
    for (const recording of recordings) await recording.waitUntilHeld();
    for (const recording of recordings) await recording.release();
    await waitFor(
        async () =>
            (
                await Promise.all(
                    recordings.map((recording) => recording.submissions())
                )
            ).every(([first]) => first.waited || first.revert !== null),
        h.event.protocolEventTimeoutMs()
    );
    const adoptionRefusal = await adoption.release();
    return {
        forkId,
        successor,
        adoptionRefusal,
        anchorAfterRefusal: await readChainAnchor(h),
        uploads: (
            await Promise.all(
                recordings.map((recording) => recording.submissions())
            )
        )
            .flat()
            .map(({ encodedDispute, revert }) => ({
                encodedDispute,
                revert: revert?.name ?? null
            })),
        reduceAgain: async () => {
            await waitFor(
                async () => (await h.query.killPeriod(successor)).isExpired,
                h.event.protocolEventTimeoutMs() * 2
            );
            await releaseReductions(h);
            await reduceWindowOnChain(h, honest[0], successor);
            return (await h.query.reducedForkOnChain(successor)) as ForkId;
        }
    };
}

/** The disputed fork, its successor and the controls of the delayed reduction. */
export type LateSlashBehindDelayedReduce = {
    forkId: ForkId;
    successor: ForkId;
    /** Each honest peer's uploads so far, in the order of peers 0 and 3. */
    uploads: () => Promise<
        { encodedDispute: string; revert: string | null }[][]
    >;
    /** Sends every held reduction of the first window. */
    releaseReduce: () => Promise<void>;
    /** Lets every peer reduce the successor's window; the final fork. */
    reduceAgain: () => Promise<ForkId>;
};

/**
 * The staging of {@link stageLateSlashCycle} up to the late slash, then
 * every peer reduces the first window by itself with its reduce send held
 * after the local install: the reduction is not on chain while the peers run
 * on the successor. Peer 0 installs first: its install finds the retained
 * slash, and its dispute of the successor lands before the other peers
 * install. The dispute uploads of peers 0 and 3 are recorded and sent.
 */
export async function stageLateSlashBehindDelayedReduce(
    h: MathPeerTestHarness
): Promise<LateSlashBehindDelayedReduce> {
    await h.lifecycle.start(4, 0);
    const slashedIndex = 2;
    const honest = [0, 3];
    await h.transition.advanceState({ count: 2 });
    await h.assert.sync.peersInSyncWait();
    const forkId = h.activeForkId!;
    await holdReductions(h);
    for (const { index } of h.peers)
        await h.rpcStub.suppressTimeoutCheck(index);
    await h.dispute.suppressDisputeInitiation([slashedIndex]);
    await openSelfRemovalDispute(h);
    await waitFor(
        async () => (await h.query.killPeriod(forkId)).isExpired,
        h.event.protocolEventTimeoutMs() * 2
    );
    await recordSelfSlashOnChain(h, slashedIndex);

    const reduces = await Promise.all(
        h.peers.map(({ index }) =>
            h.rpcStub.holdReductionAttempt(index, "submit")
        )
    );
    const recordings = await Promise.all(
        honest.map((index) =>
            h.rpcStub.recordDisputeSubmissions(index, { forward: true })
        )
    );
    const forkOf = (index: number) =>
        h.control(h.getPeer(index)).query.getForkId().request();
    // no reduction is on chain to follow: a peer reduces by itself, asked
    // again while its clock trails the chain's kill-period end
    const reduceLocally = (index: number) =>
        waitFor(
            async () => {
                if ((await forkOf(index)) !== forkId) return true;
                await h
                    .control(h.getPeer(index))
                    .stub.startTryReduce(forkId)
                    .request();
                return false;
            },
            h.event.protocolEventTimeoutMs(),
            1000
        );
    await reduceLocally(honest[0]);
    const successor = await forkOf(honest[0]);
    const uploads = async () =>
        (
            await Promise.all(
                recordings.map((recording) => recording.submissions())
            )
        ).map((submissions) =>
            submissions.map(({ encodedDispute, revert }) => ({
                encodedDispute,
                revert: revert?.name ?? null
            }))
        );
    await waitFor(async () => {
        const [first] = await recordings[0].submissions();
        return first !== undefined && (first.waited || first.revert !== null);
    }, h.event.protocolEventTimeoutMs());
    for (const { index } of h.peers)
        if (index !== honest[0]) await reduceLocally(index);
    return {
        forkId,
        successor,
        uploads,
        releaseReduce: async () => {
            for (const reduce of reduces) await reduce.release();
        },
        reduceAgain: async () => {
            await releaseReductions(h);
            await reduceWindowOnChain(h, honest[0], successor);
            return (await h.query.reducedForkOnChain(successor)) as ForkId;
        }
    };
}

/** The exits in the outbound run `peer` stores: whom the channel owes, and how much. */
export async function readOutboundExits(
    h: MathPeerTestHarness,
    peer: ReturnType<MathPeerTestHarness["getPeer"]>
): Promise<{ participant: string; amount: bigint }[]> {
    const exits = await h.execOnHost(peer, (sm) =>
        sm.storage.outboundMessages
            .tryGetMessageBlocksInRange()
            .blocks.flatMap(({ messages }) => messages)
            .map((message) => ({
                participant: String(message.participant),
                amount: String(message.balance.amount)
            }))
    );
    return exits.map(({ participant, amount }) => ({
        participant,
        amount: BigInt(amount)
    }));
}
