import {
    assertEventAuditKeepsStoredProof,
    assertEventAuditReducesFromAuditResult,
    assertForkChangeResetsStoredProof,
    assertSnapshotUpdateReRootsStoredProof
} from "@test/fixtures/StoredProofStaging";
import { MathTestSession as TestSession } from "@test/harness";

describe("E2E: Stored proof", function () {
    it("a snapshot update re-roots every peer's stored proof at the posted snapshot, and a later final block advances it above that anchor", async function () {
        await assertSnapshotUpdateReRootsStoredProof(TestSession.getHarness());
    });

    it("a dispute moves the channel to a reduced fork → each honest peer's stored proof is on the new fork with its state, none on the old fork, and a final block advances it", async function () {
        await assertForkChangeResetsStoredProof(TestSession.getHarness());
    });

    it("a pending participant below the head audits an honest dispute from its chain event, its auditing data posted → its stored proof and view stay byte for byte, and the head's state is kept only as the audit result", async function () {
        await assertEventAuditKeepsStoredProof(TestSession.getHarness());
    });

    it("a pending participant below the head audits an honest dispute from its chain event, its auditing data posted, and the window reduces to the disputer's head → its reduce data is found from the audit result", async function () {
        await assertEventAuditReducesFromAuditResult(TestSession.getHarness());
    });
});
