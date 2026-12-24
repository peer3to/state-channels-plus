// @spec-test-coverage-ignore: inconsistent proof store staging exercised by explicit ProofStoreLoss declarations
import { StateSnapshot } from "@/models";
import type { Bytes } from "@/types/types";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { suppressTimeoutChecks } from "@test/fixtures/OlderDisputeStaging";
import { readTipEntry } from "@test/fixtures/StateProofModuleStaging";

/** What the proof module reports for a held point whose snapshot or state is gone. */
export const LOST_POINT = "the snapshot or full state of point";

/** Three participants with two final blocks; peer 0's store loses its final point's snapshot. */
export async function loseFinalSnapshot(h: MathPeerTestHarness) {
    await h.lifecycle.start(3, 2);
    await suppressTimeoutChecks(h, [0, 1, 2]);
    await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
    const { encodedSnapshot } = await readTipEntry(h, 0);
    const { hash } = StateSnapshot.decode(encodedSnapshot as Bytes);
    await h.control(h.getPeer(0)).stub.deleteStoredSnapshot(hash).request();
    return { forkId: h.activeForkId!, damaged: h.getPeer(0) };
}
