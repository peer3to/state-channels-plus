// @spec-test-coverage-ignore: harness session-end check; a compared read is test infrastructure with no specification or implementation IDs
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

describe("Compared light client reads of a session with a disposed peer", function () {
    it("asks only the peers still running for their compared reads, so a passing test that disposed a peer stays passed", async function () {
        const h = TestSession.getHarness();
        await h.setup(2, {
            autoConnect: false,
            configOverrides: { LIGHT_CLIENT_COMPARE_READS: true }
        });

        await h.getPeer(1).p2pInstance.dispose();

        // the session's end asks the same: it throws for a peer it cannot ask
        expect(await h.differedComparedReads()).to.deep.equal([]);
    });
});
