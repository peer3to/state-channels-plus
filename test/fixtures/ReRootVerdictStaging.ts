// @spec-test-coverage-ignore: re-root verdict staging exercised by explicit ReRootVerdictHandling declarations
import type { ReRootVerdict } from "@/stateProof/types";
import { moveChainSnapshot } from "@test/fixtures/JoinSnapshotRetryStaging";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { runtimeIsClosed } from "@test/fixtures/RuntimeRootObservation";
import { storedProofView } from "@test/fixtures/StoredProofStaging";
import { waitFor } from "@test/utils/waitFor";

/**
 * Peer `peerIndex`'s re-roots report `verdict` (the re-root itself still runs), then
 * peers 0..2 post a new chain anchor. With `until: "abort"` returns once
 * `peer` aborted. With `until: "reRooted"` returns once its stored proof is
 * rooted at the new anchor and one more block of peers 0..2 reached it, so
 * the anchor handling that follows the re-root is done. Returns whether
 * `peer` aborted and, when it did not, its status.
 */
export async function postAnchorWithReRootVerdict(
    h: MathPeerTestHarness,
    peerIndex: number,
    verdict: ReRootVerdict,
    until: "abort" | "reRooted"
) {
    const peer = h.getPeer(peerIndex);
    const isAborted = () => peer.eventSpies.onAbort?.called === true;
    await h.control(peer).stub.stubReRootVerdict(verdict).request();
    try {
        const anchorHash = await moveChainSnapshot(h, { isChainOnly: true });
        if (until === "abort")
            await waitFor(
                async () => isAborted(),
                h.event.protocolEventTimeoutMs()
            );
        else {
            await waitFor(
                async () =>
                    (await storedProofView(h, peer.index))?.anchor.hash ===
                    anchorHash,
                h.event.protocolEventTimeoutMs()
            );
            await h.transition.advanceState({
                count: 1,
                waitForPeers: [...new Set([0, 1, 2, peer.index])]
            });
        }
        return {
            isAborted: isAborted(),
            status: isAborted()
                ? null
                : await h.control(peer).query.getStatus().request()
        };
    } finally {
        if (!runtimeIsClosed(peer.p2pInstance))
            await h.control(peer).stub.restoreReRootVerdict().request();
    }
}
