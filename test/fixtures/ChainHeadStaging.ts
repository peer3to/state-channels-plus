// @spec-test-coverage-ignore: chain head staging exercised by explicit EventSyncService and SpectateService declarations
import { INITIAL_SYNC_DEADLINE_TASK } from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { waitFor } from "@test/utils/waitFor";
import type { Provider } from "ethers";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** The peer's provider with the state of its pinned head. */
type HeadPinnedProvider = Provider & {
    pinnedHead: { head: number; reads: number };
};

/** A peer whose head reads answer the block the test set last. */
export type PinnedChainHead = {
    /** The chain's head at the pin. */
    startHead: number;
    /** How often the peer read its head since the pin while it waits for a block. */
    reads: () => Promise<number>;
    /** The peer's head becomes `number`, and the block is announced to it. */
    announce: (number: number) => Promise<void>;
    release: () => Promise<void>;
};

/**
 * Pins the peer's chain head: its head reads answer the block the test
 * announced last, at first the current one. The chain's own later blocks are
 * still announced and leave the head as it is: repeated notices of a head
 * that did not move. Every other chain read stays real.
 */
export async function pinChainHead(
    h: MathPeerTestHarness,
    peer: Peer
): Promise<PinnedChainHead> {
    const startHead = await h.execOnHost(peer, async (sm) => {
        const provider = sm.stateChannelManagerContract.runner!
            .provider as HeadPinnedProvider;
        const pinned = { head: await provider.getBlockNumber(), reads: 0 };
        const listenersAtPin = await provider.listenerCount("block");
        provider.pinnedHead = pinned;
        provider.getBlockNumber = async () => {
            const head = pinned.head;
            // a wait listens before it reads; a read of another owner tells
            // nothing about the wait
            if ((await provider.listenerCount("block")) > listenersAtPin)
                pinned.reads += 1;
            return head;
        };
        return pinned.head;
    });
    return {
        startHead,
        reads: () =>
            h.execOnHost(
                peer,
                (sm) =>
                    (
                        sm.stateChannelManagerContract.runner!
                            .provider as HeadPinnedProvider
                    ).pinnedHead.reads
            ),
        announce: async (number) => {
            await h.execOnHost(
                peer,
                async (sm, args) => {
                    const provider = sm.stateChannelManagerContract.runner!
                        .provider as HeadPinnedProvider;
                    provider.pinnedHead.head = args.number;
                    await provider.emit("block", args.number);
                    return true;
                },
                { number }
            );
        },
        release: async () => {
            await h.execOnHost(peer, (sm) =>
                Reflect.deleteProperty(
                    sm.stateChannelManagerContract.runner!.provider!,
                    "getBlockNumber"
                )
            );
        }
    };
}

/** How far the participants' chain head is ahead of the joiner's. */
const BLOCKS_AHEAD = 3;

/**
 * Three participants and two final blocks. A fresh joiner's chain head is
 * pinned, the chain mines `BLOCKS_AHEAD` more blocks, and the joiner
 * connects: its initial sync's first answer names a chain block above its
 * head, so it waits for its next block. That block is announced: the
 * answer's own block with `isReached`, else the one after the pinned head,
 * still below it. The joiner's initial-sync deadline never runs and its
 * disposal is held until `release`.
 */
export async function connectJoinerBehindServedHead(
    h: MathPeerTestHarness,
    isReached: boolean
) {
    await h.lifecycle.start(3, 0);
    await h.transition.advanceState({ count: 2, waitForFinalization: true });
    await h.assert.sync.peersInSyncWait();
    const participants = h.peers.slice(0, 3);
    for (const peer of participants) {
        await h.rpcStub.suppressTimeoutCheck(peer.index);
        await h.control(peer).stub.stubCountSpectateRequests().request();
    }
    const joiner = await h.join.createSpectatorPeer();
    await h.rpcStub.recordScheduledTasks(joiner.index, {
        suppressPrefix: INITIAL_SYNC_DEADLINE_TASK
    });
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(joiner.index);
    const restoreRecorder = await h.rpcStub.recordSpectateSync(joiner.index, {
        forward: true
    });
    const head = await pinChainHead(h, h.getPeer(joiner.index));
    for (let i = 0; i < BLOCKS_AHEAD; i++) await h.rpcStub.mineTransferBlock();
    const requestCounts = () =>
        Promise.all(
            participants.map((peer) =>
                h.control(peer).stub.getSpectateRequestCount().request()
            )
        );
    await h.join.connectSpectator(joiner);
    await waitFor(
        async () =>
            (await requestCounts()).some((count) => count > 0) &&
            (await head.reads()) > 0,
        h.event.protocolEventTimeoutMs()
    );
    const syncs = () => h.rpcStub.spectateSyncSettles(joiner.index);
    const settledBefore = (await syncs()).length;
    await head.announce(
        isReached ? await h.provider.getBlockNumber() : head.startHead + 1
    );
    return {
        joiner,
        settledBefore,
        /** The initial sync's time limit: two agreement times. */
        waitLimitMs: await h.execOnHost(
            h.getPeer(joiner.index),
            (sm) => sm.timeConfig.agreementTime * 2 * 1000
        ),
        syncs,
        requestCounts,
        aborts: () => joiner.eventSpies.onAbort?.callCount ?? 0,
        release: async () => {
            await restoreRecorder();
            await head.release();
            await releaseDisposal();
        }
    };
}
