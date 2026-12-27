// @spec-test-coverage-ignore: progress order staging exercised by explicit DisputeReplayPersistence declarations
import { StateSnapshot } from "@/models";
import type { ChannelHeight } from "@/types/channelHeight";
import type { Bytes } from "@/types/types";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";

/** The snapshot at the peer's final point. */
export async function readFinalSnapshot(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<StateSnapshot> {
    return StateSnapshot.decode(
        (await h.execOnHost(h.getPeer(peerIndex), (sm) =>
            String(sm.stateProof.getFinalPoint(sm.forkId)!.snapshot.encode())
        )) as Bytes
    );
}

/**
 * Whether the peer's dispute replay skips the reconstruction of a dispute
 * whose final block is at `disputeFinal`: its view cannot win a reduction
 * against the peer's own.
 */
export async function isDisputeProvenLosing(
    h: MathPeerTestHarness,
    peerIndex: number,
    disputeFinal: ChannelHeight
): Promise<boolean> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) =>
            sm.disputeValidationService["disputeReplay"]["isProvenLosing"](
                sm.forkId,
                args.disputeFinal
            ),
        { disputeFinal }
    );
}
