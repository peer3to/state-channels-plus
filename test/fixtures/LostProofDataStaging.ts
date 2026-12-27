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
    await h.lifecycle.start(3, 0);
    await suppressTimeoutChecks(h, [0, 1, 2]);
    const { stub, query } = h.control(h.getPeer(0));
    await stub.recordConfirmationOperations().request();
    await h.transition.advanceState({ count: 2, waitForFinalization: true });
    await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
    // a late signature would read the lost point before the tested path does
    await h.rpcStub.dropNetworkConfirmations(0);
    const heldHashes = await Promise.all(
        [1, 2].map(async (height) => {
            const hash = await query
                .getBlockHashAt(h.activeForkId!, height)
                .request();
            if (hash === null) throw new Error(`no final block ${height}`);
            return hash;
        })
    );
    await stub.settleConfirmationOperations(heldHashes).request();
    const { encodedSnapshot } = await readTipEntry(h, 0);
    const { hash } = StateSnapshot.decode(encodedSnapshot as Bytes);
    await stub.deleteStoredSnapshot(hash).request();
    return { forkId: h.activeForkId!, damaged: h.getPeer(0) };
}
