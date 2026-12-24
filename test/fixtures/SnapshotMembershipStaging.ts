// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import { StateSnapshot } from "@/models";
import { Type } from "@/utils";
import { MathPeerTestHarness } from "@test/harness";
import { expect } from "chai";

/** The channel's first snapshot and a later one posted on the same fork. */
export type StagedSnapshots = {
    opened: StateSnapshot;
    latest: StateSnapshot;
    /** the block that posted `latest` */
    latestBlock: number;
};

export const stageSnapshots = async (
    h: MathPeerTestHarness
): Promise<StagedSnapshots> => {
    await h.lifecycle.start(3, 0);
    const readSnapshot = async () =>
        StateSnapshot.from(
            await h.channelManager.getStateSnapshot(h.channelId)
        );
    const opened = await readSnapshot();
    await h.transition.advanceState({
        count: 2,
        waitForFinalization: true
    });
    const posted = await h.transition.postSnapshotWait();
    expect(posted, "the same-fork snapshot post must land").to.not.equal(
        undefined
    );
    const updates = await h.channelManager.queryFilter(
        h.channelManager.filters.StateSnapshotUpdated(h.channelId)
    );
    return {
        opened,
        latest: await readSnapshot(),
        latestBlock: updates.at(-1)!.blockNumber
    };
};

/**
 * Peer 1 handles an event that carries `snapshot`, while its own chain
 * reads stay at `lagAtBlock` when given. The hash of the snapshot its
 * membership published last, or null for none.
 */
export const handleSnapshotEvent = async (
    h: MathPeerTestHarness,
    snapshot: StateSnapshot,
    options: { lagAtBlock?: number } = {}
) => {
    const peer = h.getPeer(1);
    const stub = h.control(peer).stub;
    // the peer's own handling of the posted snapshot's live event must
    // not publish while the handler under test is recorded
    await h.event.settleContractEvents(peer.index);
    await stub.recordPublishedSnapshots().request();
    const chainView =
        options.lagAtBlock === undefined
            ? undefined
            : await h.rpcStub.lagChainView(peer.index, {
                  holdLogs: false,
                  atBlock: options.lagAtBlock
              });
    try {
        await h.execOnHost(
            peer,
            (sm, args, { Codec }) =>
                sm.eventHandler.onStateSnapshotUpdated(
                    sm.channelId,
                    Codec.decode(args.encodedSnapshot, args.snapshotType)
                ),
            {
                snapshotType: Type.StateSnapshot as const,
                encodedSnapshot: snapshot.encode()
            }
        );
        return await stub.getLastPublishedSnapshotHash().request();
    } finally {
        await chainView?.release();
        await stub.restorePublishedSnapshots().request();
    }
};

/**
 * How the snapshot event's read goes wrong at the handler: its read of
 * `getStateSnapshot` gets no answer from any RPC provider once, or the
 * chain reverts the read.
 */
export type SnapshotReadFault = "fails" | "reverts";

/**
 * The latest posted snapshot is announced to a peer's handler while its
 * read of that snapshot goes wrong as `fault` says. Returns what the handler
 * published, how it ended and how many of its snapshot reads failed.
 */
export const handleSnapshotEventWithFailingRead = async (
    h: MathPeerTestHarness,
    fault: SnapshotReadFault
) => {
    const peer = h.getPeer(1);
    const control = h.control(peer);
    await h.event.settleContractEvents(peer.index);
    await control.stub.recordPublishedSnapshots().request();
    try {
        const handled = await h.execOnHost(
            peer,
            async (sm, args) => {
                const handler = sm.eventHandler;
                // read before the fault, so the handler's read is the first it meets
                const held = await sm.agreementManager.readChainSnapshot();
                const { stub, chainReads } = sm.p2pManager.localRpc;
                if (args.fault === "reverts") {
                    chainReads.observe("getStateSnapshot");
                    chainReads.failNextChainRead("getStateSnapshot", "revert");
                } else stub.stubFailChainReads("getStateSnapshot", 1);
                try {
                    const ended = await handler
                        .onStateSnapshotUpdated(sm.channelId, held.toStruct())
                        .then(
                            () => "returned" as const,
                            (error: unknown) =>
                                `threw: ${error instanceof Error ? error.message : String(error)}`
                        );
                    return {
                        ended,
                        failedReads:
                            args.fault === "reverts"
                                ? chainReads.observation("getStateSnapshot")
                                      .chain.failures.length
                                : stub.getChainReadObservation().failed
                    };
                } finally {
                    chainReads.restore("getStateSnapshot");
                    stub.restoreChainReadFailures();
                }
            },
            { fault }
        );
        return {
            ...handled,
            published: await control.stub
                .getLastPublishedSnapshotHash()
                .request(),
            heldHash: await h.query.getOnChainSnapshotHash()
        };
    } finally {
        await control.stub.restorePublishedSnapshots().request();
    }
};
