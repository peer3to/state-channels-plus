// @spec-test-coverage-ignore: anchor-adoption staging shared by the StateApplicationService anchor tests
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import StateSnapshot from "@/models/StateSnapshot";
import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { AnchorAdoption } from "@/stateManager/snapshotUpdate/StateApplicationService";
import { Status } from "@/types";
import type { Address, Bytes } from "@/types/types";
import { addressesEqual } from "@/utils";
import {
    recordHostErrors,
    runLeaveCheck,
    stageInboundBlockedExit,
    stageInboundBlockedProtocolExit
} from "@test/fixtures/BotConnectionFixesStaging";
import { suppressTimeoutChecks } from "@test/fixtures/OlderDisputeStaging";
import { readProofState } from "@test/fixtures/StateProofModuleStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** The fatal failure of an on-chain anchor a seated signer cannot follow. */
const UNFOLLOWABLE_ANCHOR_FAILURE = "StateApplication - the on-chain anchor";

/**
 * `adoptAnchor` on the peer with the encoded anchor: what the adoption did,
 * or the error it threw. A fatal failure is also reported to the runtime's
 * fatal handler: that report is awaited here and expected.
 */
export async function adoptAnchorOnHost(
    h: MathPeerTestHarness,
    peerIndex: number,
    encodedAnchor: string
): Promise<{ adoption: AnchorAdoption | null; thrown: string | null }> {
    const result = await h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const SnapshotClass = sm.stateProof.getTip(sm.forkId)!.snapshot
                .constructor as typeof StateSnapshot;
            const anchor = SnapshotClass.decode(args.encodedAnchor as Bytes);
            try {
                const adoption =
                    await sm.stateApplicationService.adoptAnchor(anchor);
                return { adoption, thrown: null };
            } catch (error) {
                return {
                    adoption: null,
                    thrown:
                        error instanceof Error ? error.message : String(error)
                };
            }
        },
        { encodedAnchor }
    );
    if (result.thrown?.includes(UNFOLLOWABLE_ANCHOR_FAILURE))
        await TestSession.settleDetached({
            expectedErrorIncludes: UNFOLLOWABLE_ANCHOR_FAILURE
        });
    return result;
}

/**
 * Three participants, then a spectator synced while they keep authoring;
 * its syncs have ended and all hold the same tip, above genesis. The
 * participants' timeout checks are suppressed. With `isCutOff` the spectator is then disconnected and the participants
 * author one more fully signed block it does not receive.
 */
export async function stageSyncedSpectator(
    h: MathPeerTestHarness,
    options: { isCutOff: boolean }
): Promise<{ spectatorIndex: number }> {
    await h.lifecycle.start(3, 1);
    await suppressTimeoutChecks(h, [0, 1, 2]);
    let restoreRecorder!: () => Promise<void>;
    const { peer: spectator } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1, 2],
        minimumBlocks: 0,
        maximumBlocks: 20,
        waitForFinalization: true,
        beforeConnect: async ({ index }) => {
            restoreRecorder = await h.rpcStub.recordSpectateSync(index, {
                forward: true
            });
        }
    });
    await h.assert.sync.peersInSyncWait({
        peerIndices: [0, 1, 2, spectator.index]
    });
    // A sync still handles the chain's snapshot after the status changed, and
    // a block that arrived early can start another one.
    await waitFor(async () => {
        const settles = await h.rpcStub.spectateSyncSettles(spectator.index);
        return (
            settles.some(
                ({ result }) => result.verdict === SyncVerdict.Verified
            ) &&
            settles.length ===
                (await h.rpcStub.spectateSyncCallCount(spectator.index))
        );
    }, h.event.protocolEventTimeoutMs());
    await restoreRecorder();
    if (options.isCutOff) {
        await h.network.blacklistAndDisconnectPeer(spectator.index);
        // nor does it learn the block from a chain post by a slow author
        await h.byzantine.stubCalldataHandler(spectator.index);
        await h.transition.advanceState({
            count: 1,
            waitForPeers: [0, 1, 2],
            waitForFinalization: true
        });
    }
    return { spectatorIndex: spectator.index };
}

/**
 * How the leaver's exit block is authored: on its leave turn after
 * `leaveChannel()` ("requested") or after the tail-limit force exit
 * ("forced"), or by the application on its own turn with no leave call
 * ("application").
 */
export type ExitStart = "requested" | "forced" | "application";

/**
 * `stageInboundBlockedExit` (`stageInboundBlockedProtocolExit` for an
 * application exit) with the exit authored as `exit` says (the leave
 * watchdog held), then the leaver is cut off from gossip and from the
 * chain's events; the remaining participants author one more finalized
 * block and post the snapshot that drops the leaver. The leaver holds its
 * exit block, its tip is below that anchor and its leave is still pending.
 * Returns the leaver, the encoded on-chain anchor and the restore of the
 * cut-off.
 */
export async function stageExitBehindAnchor(
    h: MathPeerTestHarness,
    exit: ExitStart
) {
    const { leaver, remainingPeerIndices, includeInboundAgain } =
        exit === "application"
            ? await stageInboundBlockedProtocolExit(h, { holdWatchdog: true })
            : await stageInboundBlockedExit(h, {
                  holdWatchdog: true,
                  isForcedExit: exit === "forced"
              });
    const restoreConfirmations = await h.rpcStub.dropNetworkConfirmations(
        leaver.index
    );
    const listener = h.control(leaver).validation;
    await listener.clearChannelListener().request();
    const restore = async () => {
        await listener.restoreChannelListener().request();
        await restoreConfirmations();
    };
    try {
        await includeInboundAgain();
        await h.transition.advanceState({
            waitForPeers: remainingPeerIndices,
            waitForFinalization: true
        });
        await h.transition.postSnapshot({ peerIndex: 0 });
        const anchor = await h.query.getOnChainStateSnapshot();
        expect(anchor.snapshotData.participants).to.not.include(leaver.address);
        return {
            leaver,
            encodedAnchor: String(anchor.encode()),
            anchorHeight: anchor.blockHeight,
            restore
        };
    } catch (error) {
        await restore();
        throw error;
    }
}

/**
 * `stageExitBehindAnchor`, then the leaver adopts the chain's anchor: it
 * confirms the exit with no fatal failure, the proof is unchanged, and the leave
 * service's own check completes the leave (SYNCED, `onLeftChannel`). The
 * held exit block alone establishes the exit: the leave request differs per
 * `exit` and is no premise of the outcome. Returns the leaver, its cut-off
 * restored.
 */
export async function assertExitBehindAnchorCompletes(
    h: MathPeerTestHarness,
    exit: ExitStart
): Promise<Peer> {
    const { leaver, encodedAnchor, anchorHeight, restore } =
        await stageExitBehindAnchor(h, exit);
    const forkId = h.activeForkId!;
    const hostErrors = recordHostErrors(leaver);
    try {
        const query = h.control(leaver).query;
        expect(
            Number(await query.getLatestBlockHeight(forkId).request())
        ).to.be.lessThan(anchorHeight);
        expect(
            await query.getLeaveChannelState().request(),
            "the exit block is held; only a leaveChannel() or force exit requested the leave"
        ).to.include({
            isLeaveRequested: exit !== "application",
            isExitBlockCommitted: true
        });
        const before = await readProofState(h, leaver.index, forkId);

        const result = await adoptAnchorOnHost(h, leaver.index, encodedAnchor);

        expect(result).to.deep.equal({
            adoption: AnchorAdoption.ExitConfirmed,
            thrown: null
        });
        expect(await readProofState(h, leaver.index, forkId)).to.deep.equal(
            before
        );
        // the leave service's own check completes the leave
        await runLeaveCheck(h, leaver);
        await h.event.waitUntilLeftChannel(leaver.index);
        expect(await query.getStatus().request()).to.equal(Status.SYNCED);
        expect(hostErrors.errors).to.deep.equal([]);
        return leaver;
    } finally {
        hostErrors.remove();
        await restore();
    }
}

/** `encoded` one block higher, without `address` among its participants. */
export function aboveWithoutParticipant(
    encoded: string,
    address: Address
): string {
    const struct = StateSnapshot.decode(encoded as Bytes).toStruct();
    return String(
        StateSnapshot.from({
            ...struct,
            blockHeight: BigInt(struct.blockHeight) + 1n,
            snapshotData: {
                ...struct.snapshotData,
                participants: struct.snapshotData.participants.filter(
                    (participant) =>
                        !addressesEqual(participant as Address, address)
                )
            }
        }).encode()
    );
}
