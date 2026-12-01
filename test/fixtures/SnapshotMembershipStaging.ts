// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import { MathPeerTestHarness } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

export type StagedSnapshots = {
    openedBlock: number;
    openedLogIndex: number;
    latestBlock: number;
    latestLogIndex: number;
};

// the channel's first snapshot (block of ChannelOpened) and a later one
// posted on the same fork; the handler answers an event carrying the
// snapshot the chain held at `snapshotBlock`
export const stageSnapshots = async (
    h: MathPeerTestHarness
): Promise<StagedSnapshots> => {
    await h.lifecycle.start(3, 0);
    const [opened] = await h.channelManager.queryFilter(
        h.channelManager.filters.ChannelOpened(h.channelId)
    );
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
    const latest = updates.at(-1)!;
    return {
        openedBlock: opened.blockNumber,
        openedLogIndex: opened.index,
        latestBlock: latest.blockNumber,
        latestLogIndex: latest.index
    };
};

export const handleSnapshotEvent = async (
    h: MathPeerTestHarness,
    snapshotBlock: number,
    event: { blockNumber: number; logIndex: number },
    closing = false,
    // the read node's head stays at this block until it is released
    lagAtBlock?: number
) => {
    const peer = h.getPeer(1);
    const stub = h.control(peer).stub;
    // the peer's own handling of the posted snapshot's live event must
    // not publish while the handler under test is recorded
    await h.event.settleContractEvents(peer.index);
    await stub.recordPublishedSnapshots().request();
    const chainView =
        lagAtBlock === undefined
            ? undefined
            : await h.rpcStub.lagChainView(peer.index, {
                  holdLogs: false,
                  atBlock: lagAtBlock
              });
    try {
        const handling = h.execOnHost(
            peer,
            async (sm, args) => {
                const contract = sm.stateChannelManagerContract;
                // the event carries the snapshot the chain held at
                // `snapshotBlock`, announced at the latest update's block
                const held = await contract.getStateSnapshot(sm.channelId, {
                    blockTag: args.snapshotBlock
                });
                // a closing snapshot has no participants
                const snapshot = !args.closing
                    ? held
                    : {
                          forkId: held.forkId,
                          blockHeight: held.blockHeight,
                          timestamp: held.timestamp,
                          snapshotData: {
                              originForkId: held.snapshotData.originForkId,
                              stateMachineStateHash:
                                  held.snapshotData.stateMachineStateHash,
                              participants: [],
                              latestInboundMessageBlockHash:
                                  held.snapshotData
                                      .latestInboundMessageBlockHash,
                              latestInboundMessageBlockHeight:
                                  held.snapshotData
                                      .latestInboundMessageBlockHeight,
                              latestOutboundMessageBlockHash:
                                  held.snapshotData
                                      .latestOutboundMessageBlockHash,
                              latestOutboundMessageBlockHeight:
                                  held.snapshotData
                                      .latestOutboundMessageBlockHeight,
                              totalDeposits: held.snapshotData.totalDeposits,
                              totalWithdrawals:
                                  held.snapshotData.totalWithdrawals
                          }
                      };
                await sm.eventHandler.onStateSnapshotUpdated(
                    sm.channelId,
                    snapshot,
                    args.event
                );
            },
            { snapshotBlock, event, closing }
        );
        if (chainView) {
            // the handler waits for the read node to reach the event's block
            await waitFor(
                async () => (await chainView.chainHeadWaitsEntered()) > 0
            );
            expect(
                await stub.getLastPublishedSnapshotHash().request()
            ).to.equal(null);
            await chainView.release();
            await h.rpcStub.mineTransferBlock();
        }
        await handling;
        return await stub.getLastPublishedSnapshotHash().request();
    } finally {
        await chainView?.release();
        await stub.restorePublishedSnapshots().request();
    }
};

/**
 * How the snapshot event's read goes wrong at the handler: its read of
 * `getStateSnapshot` fails `failures` times and then answers, the handler is
 * disposed while it waits to read again, the chain reverts the read, or the
 * head request of the handler's wait for the event's block fails once.
 */
export type SnapshotReadFault =
    | { kind: "failsThenAnswers"; failures: number }
    | { kind: "disposedWhileWaiting" }
    | { kind: "reverts" }
    | { kind: "headReadFails" };

/**
 * The latest posted snapshot is announced to a peer's handler while its
 * read of that snapshot goes wrong as `fault` says. Returns what the handler
 * published, how it ended, the delay of each wait before a new read, and how
 * many reads failed.
 */
export const handleSnapshotEventWithFailingRead = async (
    h: MathPeerTestHarness,
    staged: StagedSnapshots,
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
                const contract = sm.stateChannelManagerContract;
                // the event carries the snapshot the chain held at its block;
                // read before the fault, so the handler's read is the first it meets
                const held = await contract.getStateSnapshot(sm.channelId, {
                    blockTag: args.blockNumber
                });
                const { stub, chainReads } = sm.p2pManager.localRpc;
                if (args.fault.kind === "reverts") {
                    chainReads.observe("getStateSnapshot");
                    chainReads.failNextChainRead("getStateSnapshot", "revert");
                } else if (args.fault.kind === "headReadFails")
                    chainReads.failNextHeadRead();
                else
                    stub.stubFailChainReads(
                        "getStateSnapshot",
                        args.fault.kind === "failsThenAnswers"
                            ? args.fault.failures
                            : Number.MAX_SAFE_INTEGER,
                        { pinnedOnly: true }
                    );
                // record-only: each line still reaches the logger. The first
                // wait is a warning, the later ones are debug lines.
                const logger = Reflect.get(handler, "logger");
                const warn = logger.warn.bind(logger);
                const debug = logger.debug.bind(logger);
                const waits: number[] = [];
                const warnedWaits: number[] = [];
                const delayOf = (meta: unknown) =>
                    typeof meta === "object" &&
                    meta !== null &&
                    "delayMs" in meta &&
                    typeof meta.delayMs === "number"
                        ? meta.delayMs
                        : undefined;
                logger.warn = (...warnArgs: Parameters<typeof warn>) => {
                    const delayMs = delayOf(warnArgs[1]);
                    if (delayMs !== undefined) {
                        waits.push(delayMs);
                        warnedWaits.push(delayMs);
                    }
                    return warn(...warnArgs);
                };
                logger.debug = (...debugArgs: Parameters<typeof debug>) => {
                    const delayMs = delayOf(debugArgs[1]);
                    if (delayMs !== undefined) waits.push(delayMs);
                    return debug(...debugArgs);
                };
                try {
                    let isSettled = false;
                    const handling = handler
                        .onStateSnapshotUpdated(sm.channelId, held, {
                            blockNumber: args.blockNumber,
                            logIndex: args.logIndex
                        })
                        .then(
                            () => ({ ended: "returned" as const }),
                            () => ({ ended: "threw" as const })
                        )
                        .finally(() => {
                            isSettled = true;
                        });
                    if (args.fault.kind === "disposedWhileWaiting") {
                        while (waits.length === 0 && !isSettled)
                            await new Promise((resolve) =>
                                setTimeout(resolve, 20)
                            );
                        handler.dispose();
                    }
                    const ended = await handling;
                    return {
                        ...ended,
                        waits,
                        warnedWaits,
                        failedReads:
                            args.fault.kind === "reverts"
                                ? chainReads.observation("getStateSnapshot")
                                      .chain.failures.length
                                : stub.getChainReadObservation().failed
                    };
                } finally {
                    logger.warn = warn;
                    logger.debug = debug;
                    chainReads.restore("getStateSnapshot");
                    stub.restoreChainReadFailures();
                }
            },
            {
                blockNumber: staged.latestBlock,
                logIndex: staged.latestLogIndex,
                fault
            }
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
