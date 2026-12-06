import { ChainReadFailedError } from "@/utils/chainRead";
import {
    failureOfDestroyedProvider,
    failureOfFixedNodeAnswer,
    failureOfHeaderNotFound,
    failureOfInternalErrorWithoutData,
    failureOfLimitExceeded,
    failureOfRevertWithData,
    failureOfStoppedProvider
} from "@test/fixtures/node/ChainReadFixture";
import { expect } from "chai";
import { isError } from "ethers";

describe("Unit: chainRead", function () {
    it("a revert that carries data passes through unchanged", async () => {
        const failure = await failureOfRevertWithData();
        expect(failure).not.to.be.instanceOf(ChainReadFailedError);
        expect(isError(failure, "CALL_EXCEPTION")).to.equal(true);
    });

    it("a transport fault with no node left to serve becomes a ChainReadFailedError that keeps its cause", async () => {
        const failure = await failureOfStoppedProvider();
        expect(failure).to.be.instanceOf(ChainReadFailedError);
        expect((failure as ChainReadFailedError).cause).to.be.instanceOf(Error);
    });

    it("a read on a destroyed chain access passes through unchanged", async () => {
        const failure = await failureOfDestroyedProvider();
        expect(failure).not.to.be.instanceOf(ChainReadFailedError);
        expect(isError(failure, "UNSUPPORTED_OPERATION")).to.equal(true);
    });

    it("a -32000 header not found answer becomes a ChainReadFailedError that keeps its cause", async () => {
        const failure = await failureOfHeaderNotFound();
        expect(failure).to.be.instanceOf(ChainReadFailedError);
        expect(
            isError((failure as ChainReadFailedError).cause, "CALL_EXCEPTION")
        ).to.equal(true);
    });

    it("a -32000 answer other than header not found is the node's answer and passes through unchanged", async () => {
        const failure = await failureOfFixedNodeAnswer();
        expect(failure).not.to.be.instanceOf(ChainReadFailedError);
        expect(isError(failure, "CALL_EXCEPTION")).to.equal(true);
    });

    it("a -32005 limit exceeded answer becomes a ChainReadFailedError that keeps its cause", async () => {
        const failure = await failureOfLimitExceeded();
        expect(failure).to.be.instanceOf(ChainReadFailedError);
        expect(
            isError((failure as ChainReadFailedError).cause, "CALL_EXCEPTION")
        ).to.equal(true);
    });

    it("a -32603 answer without revert data becomes a ChainReadFailedError that keeps its cause", async () => {
        const failure = await failureOfInternalErrorWithoutData();
        expect(failure).to.be.instanceOf(ChainReadFailedError);
        expect(
            isError((failure as ChainReadFailedError).cause, "CALL_EXCEPTION")
        ).to.equal(true);
    });
});
