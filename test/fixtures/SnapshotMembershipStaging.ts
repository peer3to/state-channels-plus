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
