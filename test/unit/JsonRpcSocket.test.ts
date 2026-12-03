// @spec-test-coverage-ignore: checks of a test-owned JSON-RPC client; not protocol behavior, no specification or implementation IDs apply
import {
    framesOfAnswer,
    requestAfterClose,
    requestsOnDroppedSocket
} from "@test/fixtures/node/LightClientEndpointCheckFixture";
import { expect } from "chai";

describe("JsonRpcSocket", function () {
    it("fails a request in flight, and every later one, when the node drops the socket", async function () {
        const { inFlight, afterDrop } = await requestsOnDroppedSocket();
        expect(inFlight)
            .to.be.instanceOf(Error)
            .with.property("message")
            .that.matches(/closed with code \d+$/);
        expect(afterDrop).to.equal(inFlight);
    });

    it("fails a request made after the socket was closed", async function () {
        const failure = await requestAfterClose();
        expect(failure)
            .to.be.instanceOf(Error)
            .with.property("message")
            .that.matches(/was closed$/);
    });

    it("offers a frame to a frame listener as text with its length, and still answers the request when the listener leaves it", async function () {
        const { chainId, nodeChainId, frames } = await framesOfAnswer(false);
        expect(chainId).to.equal(nodeChainId);
        expect(frames).to.have.length(1);
        expect(JSON.parse(frames[0].frame).result).to.equal(nodeChainId);
        expect(frames[0].bytes).to.equal(Buffer.byteLength(frames[0].frame));
    });

    it("neither parses nor passes on a frame a frame listener took, so its request stays unanswered", async function () {
        const { chainId, frames } = await framesOfAnswer(true);
        expect(chainId).to.equal("unanswered");
        expect(frames).to.have.length(1);
    });
});
