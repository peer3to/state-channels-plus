// @distributed-requires: lightClient
import { LightClientProviderFixture } from "@test/fixtures/lightClient/LightClientProviderFixture";
import { RECORDED_VERIFIER_CALLS } from "@test/fixtures/lightClient/recordedVerifierCalls";
import { expect } from "chai";
import path from "node:path";

/** The addresses the test node stores the chain's revert stub at. */
const XCM_PRECOMPILE = "0x0000000000000000000000000000000000000800";
const VERIFIER = "0x0000000000000000000000000000000000000101";
const STUB = "0x60006000fd";

/** How a call ended: its answer, or the revert data it failed with. */
async function outcomeOf(call: Promise<string>) {
    return call.then(
        (data) => ({ data }),
        (error: { code?: string; data?: string }) => ({
            code: error.code,
            data: error.data
        })
    );
}

describe("Light client precompiles over a node that stores the chain's stub", function () {
    let fixture: LightClientProviderFixture | undefined;

    afterEach(async function () {
        await fixture?.stop();
        fixture = undefined;
    });

    it("leaves a call to 0x…0800 to the node because the node stores the stub there, and a call to 0x…0101 when nothing is registered there, with the node's answer", async function () {
        fixture = await LightClientProviderFixture.start();
        const { node, provider } = fixture;
        expect(await node.provider.getCode(XCM_PRECOMPILE)).to.equal(STUB);
        expect(await node.provider.getCode(VERIFIER)).to.equal(STUB);
        const xcmCall = { to: XCM_PRECOMPILE, data: "0x12345678" };

        expect(await outcomeOf(provider.call(xcmCall))).to.deep.equal(
            await outcomeOf(node.provider.call(xcmCall))
        );

        expect(
            provider.lightClientCounters,
            "counts after 0x…0800"
        ).to.deep.include({
            fromPushedState: 0,
            withFallbackRead: 0,
            leftToNodes: 1,
            failed: 0
        });

        const [{ input, output }] = RECORDED_VERIFIER_CALLS;
        const verifierCall = { to: VERIFIER, data: `0x${input}` };

        const answer = await provider.call(verifierCall);

        expect(answer, "the recorded output").to.equal(`0x${output}`);
        expect(answer, "the node's answer").to.equal(
            await node.provider.call(verifierCall)
        );
        expect(
            provider.lightClientCounters,
            "counts after 0x…0101"
        ).to.deep.include({
            fromPushedState: 0,
            withFallbackRead: 0,
            leftToNodes: 2,
            failed: 0
        });
    });

    it("runs a call to 0x…0101 locally when a precompile is registered there, and every recorded verifier call equals the node's answer with the reads compared", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true,
            customPrecompiles: [
                {
                    address: VERIFIER,
                    module: path.resolve(
                        __dirname,
                        "../fixtures/lightClient/RecordedVerifierPrecompile.ts"
                    )
                }
            ]
        });
        const { node, provider } = fixture;

        for (const { input } of RECORDED_VERIFIER_CALLS) {
            const call = { to: VERIFIER, data: `0x${input}` };
            expect(await outcomeOf(provider.call(call))).to.deep.equal(
                await outcomeOf(node.provider.call(call))
            );
        }

        // the last recorded call failed, and both reverted with no data
        expect(provider.lightClientCounters).to.deep.include({
            leftToNodes: 0,
            failed: 0
        });
        expect(provider.readComparisons).to.deep.equal({
            matched: RECORDED_VERIFIER_CALLS.length,
            differed: 0,
            notCompared: 0
        });
    });
});
