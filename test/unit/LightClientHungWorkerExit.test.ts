import { runHostProcess } from "@test/fixtures/node/hostProcess";
import { expect } from "chai";
import path from "node:path";

const HOST = path.join(__dirname, "../fixtures/node/HungLightClientHost.ts");
/** Process and TypeScript startup and the hang, below the 60 s Mocha timeout. */
const HOST_EXIT_DEADLINE_MS = 45_000;

describe("A process whose light client worker hangs for good", function () {
    it("ends by itself with code 0 once its runtime is disposed, with the hung worker still running", async function () {
        const { code, signal, output } = await runHostProcess(
            HOST,
            HOST_EXIT_DEADLINE_MS
        );

        // the hang was reported fatal once, and the worker still ran as everything else was closed
        expect(JSON.parse(output.trim().split("\n").at(-1)!)).to.deep.equal({
            failure: "ChainReadFailedError",
            reported: ["ChainReadFailedError"],
            workers: 1
        });
        expect({ code, signal }).to.deep.equal({ code: 0, signal: null });
    });
});
