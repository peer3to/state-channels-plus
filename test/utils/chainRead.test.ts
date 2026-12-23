import { ChainReadFailedError } from "@/evm/p2pRuntime/rpcNodes/ChainReadFailedError";
import {
    failureOfDestroyedProvider,
    failureOfFixedNodeAnswer,
    failureOfHeaderNotFound,
    failureOfInternalErrorWithoutData,
    failureOfLimitExceeded,
    failureOfListedOutOfGas,
    failureOfResourceUnavailable,
    failureOfRevertWithData,
    failureOfStoppedProvider,
    failureOfUnknownBlock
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

    it("an out of gas answer the provider lists is the chain's answer and passes through unchanged", async () => {
        const failure = await failureOfListedOutOfGas();
        expect(failure).not.to.be.instanceOf(ChainReadFailedError);
        expect(isError(failure, "CALL_EXCEPTION")).to.equal(true);
    });

    it("a -32002 resource unavailable answer becomes a ChainReadFailedError that keeps its cause", async () => {
        const failure = await failureOfResourceUnavailable();
        expect(failure).to.be.instanceOf(ChainReadFailedError);
        expect(
            isError((failure as ChainReadFailedError).cause, "CALL_EXCEPTION")
        ).to.equal(true);
    });

    it("a 4003 unknown block answer becomes a ChainReadFailedError that keeps its cause", async () => {
        const failure = await failureOfUnknownBlock();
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
