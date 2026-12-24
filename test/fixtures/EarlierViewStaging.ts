// @spec-test-coverage-ignore: shared staging for the mapped dispute audit cases
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";

/** A peer's own encoded proof and auditing data at an earlier height. */
export type EarlierView = {
    encodedStateProof: string;
    encodedAuditingData: string;
};

/**
 * Capture peer `peerIndex`'s view at `height` of the active fork. The
 * maintained proof prunes it once finality moves past it, so capture it
 * while `height` is still the peer's tip or in its unfinalized tail.
 */
export async function captureEarlierView(
    h: MathPeerTestHarness,
    peerIndex: number,
    height: number
): Promise<EarlierView> {
    return h
        .control(h.getPeer(peerIndex))
        .dispute.buildOwnAuditingData(h.activeForkId!, height)
        .request();
}

/**
 * Make peer `peerIndex`'s next constructed dispute claim `view` as its
 * latest state instead of its current view.
 */
export async function stubEarlierViewDispute(
    h: MathPeerTestHarness,
    peerIndex: number,
    view: EarlierView,
    options?: { autoRestore?: boolean; markMalicious?: boolean }
): Promise<void> {
    await h.tamper.stubConstructDispute(
        peerIndex,
        (dispute, sm, args) => {
            sm.p2pManager.localRpc.dispute.replaceWithEarlierView(
                dispute,
                args.encodedStateProof as string,
                args.encodedAuditingData as string
            );
        },
        {
            autoRestore: options?.autoRestore,
            markMalicious: options?.markMalicious,
            args: view
        }
    );
}
