// @spec-test-coverage-ignore: dry-run calldata recovery staging exercised by explicit SyncMerge declarations
import {
    observedSyncOnServedPayload,
    TAIL_REJECTED,
    withForgedLastBlock
} from "@test/fixtures/AtomicSyncStaging";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import {
    latestHeight,
    nextWriters,
    servedPayload
} from "@test/fixtures/MilestoneSyncStaging";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

/** Host state of the posted-block intake counter. */
type PostedIntakes = { postedIntakes?: string[] };

/**
 * Three participants; one misses the next two blocks. The first is posted on
 * chain and is older than the agreement time; the participant's event of the
 * post is held. It syncs a proof whose second block is forged: the dry run
 * recovers the first block's post, accepts that block and rejects the
 * second. Then the participant's queue runs and the held event arrives.
 * Returns the participant's height gain right after the sync and at the end,
 * and how often its queue took the posted block.
 */
export async function failSyncThatRecoversPostedBlock(h: MathPeerTestHarness) {
    await h.lifecycle.start(3, 0, { timeConfig: { chainFallbackTime: 60 } });
    await h.transition.advanceState({ count: 2, waitForFinalization: true });
    await h.assert.sync.peersInSyncWait();
    const forkId = h.activeForkId!;
    const [first, second, silent] = await nextWriters(h, 0, 3);
    for (const { index } of h.peers)
        await h.rpcStub.suppressTimeoutCheck(index);
    const participant = h.getPeer(silent);
    const responder = h.getPeer(first);
    const { stub } = h.control(participant);
    const restoreConfirmations =
        await h.rpcStub.dropNetworkConfirmations(silent);
    await stub.stubHoldCalldataPostedEvents().request();
    const queue = await h.rpcStub.holdScheduledTasks(
        silent,
        "BlockQueueManager."
    );
    for (const index of [first, second])
        await h
            .control(h.getPeer(index))
            .stub.stubSuppressMaybePostBlockOnChain()
            .request();
    const head = await latestHeight(h, participant, forkId);
    await h.transition.advanceState({
        count: 2,
        waitForPeers: [first, second],
        waitForFinalization: false
    });
    const posted = (await h
        .control(responder)
        .query.getBlockByHeight(forkId, head + 1)
        .request())!;
    await h.transition.postBlockCalldataOnChainWait(
        responder,
        posted.encodedSignedBlock
    );
    await waitFor(
        () =>
            h.execOnHost(
                responder,
                (sm, args, { Clock }) =>
                    Clock.getTimeInSeconds() >
                    sm.stateProof.getTip(args.forkId)!.block.timestamp +
                        2 * sm.timeConfig.agreementTime,
                { forkId }
            ),
        h.event.protocolEventTimeoutMs()
    );
    await h.execOnHost(participant, (sm) => {
        const manager = sm.blockQueueManager as typeof sm.blockQueueManager &
            PostedIntakes;
        const intakes: string[] = [];
        manager.postedIntakes = intakes;
        const ingest = manager.ingestPostedBlock.bind(manager);
        manager.ingestPostedBlock = (calldata) => {
            intakes.push(String(calldata.signedBlock.encodedBlock));
            return ingest(calldata);
        };
        return true;
    });
    const outsider = ethers.Wallet.createRandom();
    const forged = await withForgedLastBlock(
        await servedPayload(h, responder, forkId),
        outsider,
        { header: { participant: outsider.address } }
    );
    // the drop also takes posted blocks; no gossip of these blocks follows
    await restoreConfirmations();
    const observed = await observedSyncOnServedPayload(
        h,
        participant,
        responder,
        forged,
        forkId,
        null
    );
    expect(observed.result).to.deep.equal(TAIL_REJECTED);
    expect(
        observed.replay.map(({ isAccepted }) => isAccepted),
        "premise - the dry run accepted the posted block"
    ).to.deep.equal([true, false]);
    const afterSync = await latestHeight(h, participant, forkId);
    await queue.release(true);
    await waitFor(
        async () => (await latestHeight(h, participant, forkId)) > head,
        h.event.protocolEventTimeoutMs()
    );
    await stub.restoreCalldataPostedEvents().request();
    await h.event.settleContractEvents(participant.index);
    return {
        gainedBySync: afterSync - head,
        gained: (await latestHeight(h, participant, forkId)) - head,
        postedIntakes: await h.execOnHost(
            participant,
            (sm) =>
                (
                    sm.blockQueueManager as typeof sm.blockQueueManager &
                        PostedIntakes
                ).postedIntakes!.length
        )
    };
}
