// @spec-test-coverage-ignore: staging of an own join and exit within one sync, exercised by explicit SyncMerge declarations
import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { BlockOrigin } from "@/storage/QueueStorage";
import { Status } from "@/types";
import type { ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import { observedSync } from "@test/fixtures/AtomicSyncStaging";
import { readTrackedJoin } from "@test/fixtures/ForceJoinCountingStaging";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import {
    latestHeight,
    syncFromResponder
} from "@test/fixtures/MilestoneSyncStaging";
import { readMathPeer } from "@test/fixtures/OffChainPromotionFixture";
import { MathTestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

const FOUNDERS = [0, 1, 2];
/** The turn at which founder 0's block consumes a join and the joiner, fourth in the order, writes next. */
const JOIN_TURN = 6;
/** The turns after which three and four writers are both back at the same place. */
const TURN_CYCLE = 12;

/**
 * The next block above `host`'s tip, authored and signed by `author` with
 * the call `data`: `host` assembles its real transition and commits nothing.
 */
async function assembleBlockOf(
    h: MathPeerTestHarness,
    host: Peer,
    author: Peer,
    data: string
): Promise<string> {
    const encodedBlock = await h.execOnHost(
        host,
        (sm, args, { Clock, Codec }) =>
            sm.withMutex(
                async () => {
                    const { forkId } = sm;
                    const previous = sm.stateProof.getTip(forkId)!;
                    const height = previous.block.height + 1;
                    const timestamp = Math.max(
                        Clock.getTimeInSeconds(),
                        previous.block.timestamp
                    );
                    const transaction = {
                        header: {
                            channelId: sm.channelId,
                            participant: args.author,
                            forkId,
                            transactionCnt: BigInt(height),
                            timestamp: BigInt(timestamp)
                        },
                        body: { data: args.data }
                    };
                    const state = await sm.diamondStateMachine.getState();
                    try {
                        const assembled =
                            await sm.snapshotAssemblyService.assembleFromTransaction(
                                { forkId, height },
                                transaction,
                                previous.snapshot,
                                [],
                                timestamp,
                                sm.diamondStateMachine
                            );
                        if (!assembled.success)
                            throw new Error("the staged transaction fails");
                        return String(
                            Codec.encode(
                                sm.blockProductionService["createBlock"](
                                    transaction,
                                    assembled.stateSnapshot,
                                    [],
                                    previous.block
                                ),
                                args.blockType
                            )
                        );
                    } finally {
                        await sm.diamondStateMachine.setState(state);
                    }
                },
                { taskName: "test block assembly" }
            ),
        { author: author.address, data, blockType: Type.Block as const }
    );
    return Codec.encode(
        {
            signedBlock: {
                encodedBlock,
                signature: await author.signer.signMessage(
                    ethers.getBytes(ethers.keccak256(encodedBlock))
                )
            },
            signatures: []
        },
        Type.BlockConfirmation
    ) as string;
}

/**
 * Three founders and a pending joiner that observed its landed join and
 * receives no block. Founder 0's next block consumes the join and gives the
 * joiner the turn; the block of that turn is the joiner's own exit, signed
 * with its key and unknown to its runtime; founder 1's block follows.
 * Founder 2 receives none of them: its missing signature keeps all three
 * unfinalized. One sync then replays the three at the joiner: the join seats
 * it and is over, and its exit is committed while the chain still lists it.
 * Once founder 2 signed, the exit is final: the joiner posts it and its
 * leave ends once, with no dispute.
 */
export async function assertOwnJoinAndExitInOneSync(
    h: MathPeerTestHarness
): Promise<void> {
    const prepared = await h.scenario.syncSpectatorAndPrepareJoin(2);
    const forkId: ForkId = h.activeForkId!;
    const joiner = h.getPeer(prepared.joiner.index);
    const [founder, , absent] = FOUNDERS.map((index) => h.getPeer(index));
    for (const peer of h.peers) {
        await h.rpcStub.suppressTimeoutCheck(peer.index);
        await h
            .control(peer)
            .stub.stubSuppressMaybePostBlockOnChain()
            .request();
    }
    while ((await turnIndex(h)) % TURN_CYCLE !== JOIN_TURN)
        await h.transition.advanceState({
            waitForPeers: [...FOUNDERS, joiner.index],
            waitForFinalization: true
        });
    const restoreJoiner = await h.rpcStub.dropNetworkConfirmations(
        joiner.index
    );
    const restoreAbsent = await h.rpcStub.dropNetworkConfirmations(
        absent.index
    );
    const disputes = await h.rpcStub.recordDisputeSubmissions(joiner.index, {
        forward: true
    });
    expect(
        await joiner.p2pInstance.p2pSigner.joinChannel(
            prepared.confirmation,
            prepared.expectedSnapshotHash,
            prepared.expectedForkId
        )
    ).to.equal(true);
    await waitFor(
        async () =>
            (await readTrackedJoin(h, joiner))?.countingStartsAt !== undefined,
        h.event.protocolEventTimeoutMs()
    );
    const present = [FOUNDERS[0], FOUNDERS[1]];
    await h.transition.advanceState({
        waitForPeers: present,
        waitForFinalization: false
    });
    expect(
        await h.control(founder).query.getNextToWrite().request(),
        "premise - the join gives the joiner the turn"
    ).to.equal(joiner.address);
    const exit = Codec.decode(
        await assembleBlockOf(
            h,
            founder,
            joiner,
            joiner.contractInstance.interface.encodeFunctionData("leaveChannel")
        ),
        Type.BlockConfirmation
    );
    for (const peerIndex of present)
        await h.transition.ingestBlockConfirmationWait({
            peerIndex,
            blockConfirmation: exit,
            ingestOptions: {
                origin: BlockOrigin.NETWORK,
                senderAddress: joiner.address
            },
            keepConnection: true
        });
    await h.transition.advanceState({
        waitForPeers: present,
        waitForFinalization: false
    });
    const tip = await latestHeight(h, founder, forkId);

    const observed = await observedSync(
        h,
        joiner,
        founder.address,
        forkId,
        tip
    );
    expect(observed.result.verdict).to.equal(SyncVerdict.Verified);
    expect(
        observed.replay.map(({ tipHeight }) => tipHeight),
        "premise - the join, the exit and the block after it are replayed"
    ).to.deep.equal([tip - 2, tip - 1, tip]);
    expect(observed.emissions.statusChanges).to.deep.equal([
        [Status.PENDING_PARTICIPANT, Status.PARTICIPATING]
    ]);
    expect(await readTrackedJoin(h, joiner), "the join is over").to.equal(null);
    expect(
        await h.execOnHost(joiner, (sm) => ({
            isExitBlockCommitted:
                sm.leaveChannelService.state?.isExitBlockCommitted ?? null,
            status: sm.status
        })),
        "the leave waits for finality"
    ).to.deep.equal({
        isExitBlockCommitted: true,
        status: Status.PARTICIPATING
    });
    expect(h.event.getEventCallCount(joiner.index, "onLeftChannel")).to.equal(
        0
    );

    await restoreJoiner();
    await restoreAbsent();
    expect(await syncFromResponder(h, absent, founder, forkId, tip)).to.include(
        { synced: true, latestHeight: tip }
    );
    await h.event.waitUntilLeftChannel(joiner.index);
    await MathTestSession.settleDetached();
    expect(await h.control(joiner).query.getStatus().request()).to.equal(
        Status.SYNCED
    );
    expect(h.event.getEventCallCount(joiner.index, "onLeftChannel")).to.equal(
        1
    );
    expect(await disputes.submissions()).to.deep.equal([]);
    expect(
        await h.channelManager.getOnChainThresholdSet(h.channelId)
    ).to.not.include(joiner.address);
}

/** The state machine's turn counter at founder 0. */
async function turnIndex(h: MathPeerTestHarness): Promise<number> {
    return Number((await readMathPeer(h, 0)).state.currentTurnIndex);
}
