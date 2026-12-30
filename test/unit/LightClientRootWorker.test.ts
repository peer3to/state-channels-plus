import { encodeLocalCall } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientBoundary";
import { isRootDisposedError, RootHungError } from "@/rpc/internal/RemoteRoot";
import { getThreadResources } from "@/utils/threadResources";
import { CapturedWorkers } from "@test/fixtures/lightClient/CapturedWorkers";
import {
    answerPrecompileManifest,
    CHILD_ECHO_BYTES,
    childRootPrecompileManifest,
    decodeAnswer,
    decodeChildAnswer,
    PRECOMPILE_VALUE
} from "@test/fixtures/lightClient/LightClientPrecompileManifests";
import {
    OTHER_NODE,
    SERVING_NODE,
    startLightClientRoot,
    startOwnerRoot
} from "@test/fixtures/lightClient/LightClientRootFixture";
import { peer3CallProof } from "@test/fixtures/lightClient/peer3CallProof";
import { peer3PartitionPushes } from "@test/fixtures/lightClient/peer3PartitionPushes";
import { rejectionOf } from "@test/utils/rejectionOf";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { hexlify } from "ethers";

const { contract, messages, blocks, sender } = peer3PartitionPushes;
const SUBSCRIPTION = "recorded followed topic";
const LAST_PUSHED = blocks.length - 1;
/** The bound of a start that never ends. */
const START_MAX_MS = 200;

describe("LightClientService in a worker", function () {
    let hostRoot: { dispose(): Promise<void> } | undefined;
    let owner: { dispose(): Promise<void> } | undefined;
    let workersBefore: number;

    beforeEach(function () {
        workersBefore = getThreadResources().workers;
    });

    afterEach(async function () {
        await hostRoot?.dispose();
        await owner?.dispose();
        hostRoot = undefined;
        owner = undefined;
        expect(getThreadResources().workers).to.equal(workersBefore);
    });

    /** Starts a worker root whose node answers nothing, and hands it every recorded push. */
    async function startPushed() {
        const started = await startLightClientRoot(
            async (method) => {
                throw new Error(
                    `The light client asked the node for ${method}`
                );
            },
            undefined,
            "worker"
        );
        hostRoot = started.hostRoot;
        const { lightClient } = started;
        lightClient.subscribed(SUBSCRIPTION, SERVING_NODE).send();
        for (const message of messages)
            await lightClient
                .pushed(SUBSCRIPTION, message, Date.now())
                .request();
        return lightClient;
    }

    it("answers a read from the state its serving node pushed", async function () {
        const lightClient = await startPushed();

        expect(
            await lightClient.getStorageAt(contract, "0x14").request()
        ).to.deep.include({
            status: "answered",
            value: blocks[LAST_PUSHED].storage["20"],
            source: "pushedState"
        });
    });

    it("answers a read that needs a node's proof through the host root", async function () {
        const started = await startLightClientRoot(
            undefined,
            undefined,
            "worker"
        );
        hostRoot = started.hostRoot;
        const { sender: caller, identity, data, ethCallData } = peer3CallProof;

        const answer = await started.lightClient
            .call(encodeLocalCall({ from: caller, to: identity, data }))
            .request();

        expect(answer).to.deep.include({
            status: "answered",
            value: { kind: "return", data: ethCallData },
            source: "nodeProof"
        });
    });

    it("runs a registered precompile in the worker's EVM, where the chain holds the code of a contract", async function () {
        const started = await startLightClientRoot(
            undefined,
            undefined,
            "worker",
            undefined,
            [answerPrecompileManifest()]
        );
        hostRoot = started.hostRoot;
        const { sender: caller, callerContract, data } = peer3CallProof;

        const answer = await started.lightClient
            .call(encodeLocalCall({ from: caller, to: callerContract, data }))
            .request();

        expect(answer.status).to.equal("answered");
        if (answer.status !== "answered") return;
        expect(answer.value.kind).to.equal("return");
        if (answer.value.kind !== "return") return;
        expect(decodeAnswer(answer.value.data)).to.deep.equal({
            value: PRECOMPILE_VALUE,
            isMainThread: false
        });
    });

    it("starts the child root of a registered precompile under the root in the worker, and answers through it", async function () {
        const started = await startLightClientRoot(
            undefined,
            undefined,
            "worker",
            undefined,
            [childRootPrecompileManifest()]
        );
        hostRoot = started.hostRoot;
        const { sender: caller, callerContract, data } = peer3CallProof;

        const answer = await started.lightClient
            .call(encodeLocalCall({ from: caller, to: callerContract, data }))
            .request();

        expect(answer.status).to.equal("answered");
        if (answer.status !== "answered" || answer.value.kind !== "return")
            return;
        expect(decodeChildAnswer(answer.value.data)).to.deep.equal({
            value: PRECOMPILE_VALUE,
            flag: false,
            bytes: hexlify(CHILD_ECHO_BYTES)
        });
    });

    it("sees the serving node it was told before a read that follows, with nothing awaited between", async function () {
        const lightClient = await startPushed();
        const read = () => lightClient.getBalance(sender).request();
        expect(await read()).to.deep.include({ source: "pushedState" });

        // sent and not awaited: the read behind it must see the other node
        lightClient
            .servingChanged({ node: OTHER_NODE, areReadsLeftToNodes: true })
            .send();
        const other = read();
        lightClient
            .servingChanged({ node: SERVING_NODE, areReadsLeftToNodes: false })
            .send();
        const back = await read();

        expect(await other).to.deep.include({
            status: "notLocal",
            reason: "nodeWithoutPushes"
        });
        expect(back).to.deep.include({
            status: "answered",
            source: "pushedState"
        });
    });

    it("fails a read in flight when the root is disposed", async function () {
        let asked!: () => void;
        const requested = new Promise<void>((resolve) => (asked = resolve));
        const started = await startLightClientRoot(
            () => {
                asked();
                // the node never answers
                return new Promise(() => {});
            },
            undefined,
            "worker"
        );
        hostRoot = started.hostRoot;
        const outcome = started.lightClient
            .getBalance(sender)
            .request()
            .then(
                () => undefined,
                (error: unknown) => error
            );
        await requested;

        await hostRoot.dispose();

        const error = await outcome;
        expect(isRootDisposedError(error), String(error)).to.equal(true);
    });

    it("serves and disposes under its owner when the host root is disposed first", async function () {
        const root = await startOwnerRoot();
        owner = root;
        const started = await startLightClientRoot(
            undefined,
            undefined,
            "worker",
            root
        );
        hostRoot = started.hostRoot;
        const { sender: caller, identity, data } = peer3CallProof;
        expect(
            await started.lightClient
                .call(encodeLocalCall({ from: caller, to: identity, data }))
                .request()
        ).to.deep.include({ status: "answered" });

        await started.hostRoot.dispose();
        await root.dispose();

        expect(started.failures).to.deep.equal([]);
    });

    it("serves and disposes when the owner's disposal comes first", async function () {
        const root = await startOwnerRoot();
        owner = root;
        const started = await startLightClientRoot(
            undefined,
            undefined,
            "worker",
            root
        );
        hostRoot = started.hostRoot;
        const { sender: caller, identity, data } = peer3CallProof;
        expect(
            await started.lightClient
                .call(encodeLocalCall({ from: caller, to: identity, data }))
                .request()
        ).to.deep.include({ status: "answered" });

        await root.dispose();
        // the provider disposes its host root after the runtime's disposal: safe
        await started.hostRoot.dispose();

        expect(started.failures).to.deep.equal([]);
    });

    it("fails the start of a root whose worker reports nothing in its bound, with its owner free to be disposed while the worker still runs", async function () {
        const captured = CapturedWorkers.start();
        captured.holdsStarts = true;
        const heldOwner = await startOwnerRoot();
        try {
            const failure = await rejectionOf(
                startLightClientRoot(
                    undefined,
                    undefined,
                    "worker",
                    heldOwner,
                    [],
                    START_MAX_MS
                )
            );
            await heldOwner.dispose();

            expect(failure).to.be.instanceOf(RootHungError);
            expect(captured.workers).to.have.length(1);
            expect(captured.workers[0].threadId).to.not.equal(-1);
        } finally {
            captured.stop();
            await captured.workers[0]?.terminate();
            await waitFor(() => getThreadResources().workers === workersBefore);
        }
    });
});
