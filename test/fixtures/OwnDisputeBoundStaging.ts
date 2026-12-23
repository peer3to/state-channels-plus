// @spec-test-coverage-ignore: own-dispute milestone bound and size cap staging exercised by explicit DisputeManager declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import {
    recordForceExitRequests,
    setMilestoneBound
} from "./StateProofModuleStaging";
import { errorMessage } from "@/utils/errorMessage";
import { dataLength } from "ethers";

/**
 * Three peers, three blocks. Peer 0's milestone block bound is set one
 * below the longest milestone of its proof, as if its builder had broken
 * the bound (its force exit is recorded, not run); it then starts its
 * self-removal dispute with its uploads recorded. The dispute's error and
 * the uploads sent.
 */
export async function disputeAboveMilestoneBound(
    h: MathPeerTestHarness
): Promise<{ error: string; uploads: number }> {
    await h.lifecycle.start(3, 3);
    const forkId = h.activeForkId!;
    const longest = await h.execOnHost(
        h.getPeer(0),
        (sm, args) =>
            Math.max(
                ...sm.stateProof
                    .getProof(args.forkId)!
                    .stateProof.milestones.map(
                        (milestone) => milestone.blockConfirmations.length
                    )
            ),
        { forkId }
    );
    await recordForceExitRequests(h, [0]);
    await setMilestoneBound(h, [0], longest - 1);
    const uploads = await h.rpcStub.recordDisputeSubmissions(0);
    try {
        await h
            .control(h.getPeer(0))
            .dispute.startSelfRemovalDispute(forkId)
            .request({ timeoutMs: h.event.hostExecTimeoutMs() });
        return { error: "", uploads: (await uploads.submissions()).length };
    } catch (error) {
        return {
            error: errorMessage(error),
            uploads: (await uploads.submissions()).length
        };
    } finally {
        await uploads.restore();
    }
}

/** One ABI word: the step in which an encoded dispute grows. */
const ABI_WORD_BYTES = 32;

/**
 * Three peers, three blocks. Peer 0's own cap on its encoded dispute is set
 * to the size of its self-removal dispute less `wordsAboveCap` words; it
 * then starts that dispute with its uploads recorded and forwarded. The
 * dispute's error, the encoded sizes sent and the window's commitments.
 */
export async function disputeAtSizeCap(
    h: MathPeerTestHarness,
    options: { wordsAboveCap: number }
): Promise<{
    error: string;
    size: number;
    sentSizes: number[];
    commitments: number;
}> {
    await h.lifecycle.start(3, 3);
    const forkId = h.activeForkId!;
    const disputer = h.getPeer(0);
    for (const peer of h.peers)
        await h.rpcStub.suppressTimeoutCheck(peer.index);
    await h.dispute.suppressDisputeInitiation([1, 2]);
    await h.control(disputer).dispute.setForceExit(true).request();
    const { disputeConfirmation } = await h.dispute.fetchConstructedDispute(0);
    const size = dataLength(
        String(disputeConfirmation.signedDispute.encodedDispute)
    );
    await h.execOnHost(
        disputer,
        // private and readonly: the chain's cap, read at setup
        (sm, args) =>
            Reflect.set(sm.disputeManager, "maxEncodedDisputeBytes", args.cap),
        { cap: size - options.wordsAboveCap * ABI_WORD_BYTES }
    );
    const uploads = await h.rpcStub.recordDisputeSubmissions(0, {
        forward: true
    });
    let error = "";
    try {
        await h
            .control(disputer)
            .dispute.startSelfRemovalDispute(forkId)
            .request({ timeoutMs: h.event.hostExecTimeoutMs() });
    } catch (thrown) {
        error = errorMessage(thrown);
    }
    const sentSizes = (await uploads.submissions()).map(({ encodedDispute }) =>
        dataLength(encodedDispute)
    );
    await uploads.restore();
    const commitments = (
        await h.channelManager.getWindowCommitments(h.channelId, forkId)
    ).length;
    return { error, size, sentSizes, commitments };
}
