import {
    OTHER_NODE,
    SERVING_NODE,
    startLightClientRoot
} from "@test/fixtures/lightClient/LightClientRootFixture";
import { peer3CallProof } from "@test/fixtures/lightClient/peer3CallProof";
import { peer3PartitionPushes } from "@test/fixtures/lightClient/peer3PartitionPushes";
import { expect } from "chai";

const { contract, messages, blocks, sender } = peer3PartitionPushes;
const SUBSCRIPTION = "recorded followed topic";
const LAST_PUSHED = blocks.length - 1;

describe("LightClientService over its RPC surface", function () {
    let hostRoot: Awaited<ReturnType<typeof startLightClientRoot>>["hostRoot"];

    afterEach(async function () {
        await hostRoot?.dispose();
    });

    /** Starts a root whose node answers nothing, and hands it every recorded push. */
    async function startPushed() {
        const started = await startLightClientRoot(async (method) => {
            throw new Error(`The light client asked the node for ${method}`);
        });
        hostRoot = started.hostRoot;
        const { lightClient } = started;
        lightClient.servingChanged(SERVING_NODE, undefined).send();
        lightClient.subscribed(SUBSCRIPTION, contract, SERVING_NODE).send();
        const replies = [];
        for (const message of messages)
            replies.push(
                await lightClient
                    .pushed(SUBSCRIPTION, message, Date.now())
                    .request()
            );
        return { lightClient, replies };
    }

    it("answers a read from the state its serving node pushed, and says no node proved any of it", async function () {
        const { lightClient, replies } = await startPushed();

        expect(replies.map(({ status }) => status)).to.deep.equal(
            messages.map(() => "accepted")
        );
        const answer = await lightClient
            .getStorageAt(contract, "0x14")
            .request();
        expect(answer).to.deep.include({
            status: "answered",
            value: blocks[LAST_PUSHED].storage["20"],
            source: "pushedState"
        });
        const balance = await lightClient.getBalance(sender).request();
        expect(balance).to.deep.include({
            status: "answered",
            value: BigInt(blocks[LAST_PUSHED].senderBalance).toString(),
            source: "pushedState"
        });
    });

    it("answers a read that needs a node's proof, and says a node proved some of it", async function () {
        const started = await startLightClientRoot();
        hostRoot = started.hostRoot;
        const { sender: caller, identity, data, ethCallData } = peer3CallProof;

        const answer = await started.lightClient
            .call({ from: caller, to: identity, data })
            .request();

        expect(answer).to.deep.include({
            status: "answered",
            value: { kind: "return", data: ethCallData },
            source: "nodeProof"
        });
    });

    it("refuses a push its partition cannot take, with the error that refused it", async function () {
        const started = await startLightClientRoot();
        hostRoot = started.hostRoot;
        const { lightClient } = started;
        lightClient.subscribed(SUBSCRIPTION, contract, SERVING_NODE).send();

        const reply = await lightClient
            .pushed(SUBSCRIPTION, { not: "a partition" }, Date.now())
            .request();

        expect(reply.status).to.equal("refused");
        if (reply.status !== "refused") return;
        expect(reply.error.message).to.be.a("string").and.not.equal("");
    });

    it("reads at the pushed state of the node it was last told serves it, between two reads", async function () {
        const { lightClient } = await startPushed();
        const read = () => lightClient.getStorageAt(contract, "0x14").request();
        expect(await read()).to.deep.include({
            status: "answered",
            source: "pushedState"
        });

        // another node serves now: what the first one pushed is not read
        lightClient.servingChanged(OTHER_NODE, undefined).send();
        const other = await read();
        expect(other.status).to.equal("failed");

        lightClient.servingChanged(SERVING_NODE, undefined).send();
        expect(await read()).to.deep.include({
            status: "answered",
            source: "pushedState"
        });
    });

    it("fails a read in flight when the root is disposed", async function () {
        let asked!: () => void;
        const requested = new Promise<void>((resolve) => (asked = resolve));
        const started = await startLightClientRoot(() => {
            asked();
            // the node never answers
            return new Promise(() => {});
        });
        hostRoot = started.hostRoot;
        const inFlight = started.lightClient.getBalance(sender).request();
        const outcome = inFlight.then(
            () => undefined,
            (error: unknown) => error
        );
        await requested;

        await hostRoot.dispose();

        expect(await outcome).to.be.instanceOf(Error);
    });

    it("fails its start for a chain it does not know", async function () {
        let failure: unknown;
        try {
            hostRoot = (await startLightClientRoot(undefined, "no such chain"))
                .hostRoot;
        } catch (error) {
            failure = error;
        }

        expect(failure).to.be.instanceOf(Error);
        expect((failure as Error).message).to.match(
            /Unknown light client chain 'no such chain'/
        );
    });
});
