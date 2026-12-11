// @distributed-requires: lightClient
// @spec-test-coverage-ignore: harness session-end check; a compared read is test infrastructure with no specification or implementation IDs
import { assertLightClientSlotNode } from "@test/fixtures/lightClient/LightClientFollowWire";
import { repoRoot } from "@test/utils/repoRoot";
import { expect } from "chai";
import { spawn } from "child_process";
import fs from "fs";
import path from "path";

const { HARDHAT_CLI } =
    require("../../scripts/e2e-parallel/shared/constants.js") as {
        HARDHAT_CLI: string;
    };

const CHILD_TEST =
    "reads whether its channel is open while its node answers every call otherwise";

/**
 * A test of its own, run by mocha in a child process: peer 1's light client
 * compares its reads with its node, and a proxy in front of that node answers
 * every `eth_call` with a value no call here returns, so the compare of the
 * read differs. The test body asserts nothing about the answer. It imports
 * the harness by its path: the file lives outside `test/`, where the
 * runner's path aliases do not resolve.
 */
const CHILD_SPEC = `import { MathTestSession as TestSession } from ${JSON.stringify(
    path.join(repoRoot(), "test", "harness")
)};
import { toBeHex } from "ethers";

describe("A compared read that differs", function () {
    it(${JSON.stringify(CHILD_TEST)}, async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 0, {
            rpcNodeProxiesByPeer: { 1: 1 },
            configOverrides: { LIGHT_CLIENT_COMPARE_READS: true }
        });
        const [proxy] = h.getRpcNodeProxies(1);
        const { query } = h.control(h.getPeer(1));
        const channelId = await query.getChannelId().request();
        proxy.answerRequests("eth_call", toBeHex(7, 32));
        await query.isChannelOpen(channelId).request();
        proxy.stopAnsweringRequests("eth_call");
    });
});
`;

/** Runs `args` with this Node, the env of this test; resolves its exit status and output. */
function runChild(
    args: string[]
): Promise<{ status: number | null; output: string }> {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, args, {
            cwd: repoRoot(),
            env: process.env
        });
        let output = "";
        child.stdout.on("data", (chunk) => (output += chunk));
        child.stderr.on("data", (chunk) => (output += chunk));
        child.on("error", reject);
        child.on("close", (status) => resolve({ status, output }));
    });
}

/**
 * The session-end check of the test harness: a test whose light client
 * answered a compared read otherwise than the node fails, even when its body
 * passed.
 */
describe("Compared light client reads at the end of a test session", function () {
    before(function () {
        assertLightClientSlotNode();
    });

    it("fails a passing test whose light client answered a compared read otherwise than its node", async function () {
        const temp = path.join(repoRoot(), "temp");
        fs.mkdirSync(temp, { recursive: true });
        const dir = fs.mkdtempSync(path.join(temp, "compared-read-"));
        try {
            const spec = path.join(dir, "ComparedReadDiffers.test.ts");
            fs.writeFileSync(spec, CHILD_SPEC);

            const { status, output } = await runChild([
                HARDHAT_CLI,
                "test",
                "--no-compile",
                spec
            ]);

            expect(status, output).to.not.equal(0);
            expect(output).to.include(`"after each" hook for "${CHILD_TEST}"`);
            expect(output).to.match(
                /Light client answered compared reads otherwise than the RPC node: peer 1: [1-9]/
            );
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
