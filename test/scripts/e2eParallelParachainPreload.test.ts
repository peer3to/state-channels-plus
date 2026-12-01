// @spec-test-coverage-ignore: developer test-orchestration tooling; not protocol behavior, no specification or implementation IDs apply
import { forkedWorkerEnvironment } from "@test/fixtures/distributed/forkedWorkerEnvironment";
import { feeQuoteNodeOptions } from "@test/utils/nodeInfra";
import { expect } from "chai";

describe("e2e-parallel parachain fee quote preload", () => {
    it("adds the runner repository's fee quote preload to a parachain run's NODE_OPTIONS", () => {
        expect(
            feeQuoteNodeOptions("--max-old-space-size=4096", "/runner")
        ).to.equal(
            "--max-old-space-size=4096 -r /runner/test/utils/peer3FeeData.js"
        );
        expect(feeQuoteNodeOptions(undefined, "/runner")).to.equal(
            "-r /runner/test/utils/peer3FeeData.js"
        );
    });

    it("fails a parachain run that has no runner repository root", () => {
        expect(() => feeQuoteNodeOptions("", undefined)).to.throw(
            "A parachain run needs the runner repository root"
        );
    });

    it("starts the real guest's worker with the runner repository as its runner root, apart from the project", async () => {
        // The worker builds the preload from this root: a consumer project
        // has no copy of the fee quote file.
        const { start } = await forkedWorkerEnvironment({});
        expect(start.kind).to.equal("START");
        expect(start.config.runnerRoot).to.match(/[\\/]workspace[\\/]runner$/);
        expect(start.config.projectRoot).to.match(
            /[\\/]workspace[\\/]project$/
        );
    });
});
