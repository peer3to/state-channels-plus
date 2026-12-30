import {
    encodeLocalCall,
    encodeQuantity
} from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientBoundary";
import { isRootDisposedError } from "@/rpc/internal/RemoteRoot";
import { LightClientRoot } from "@/rpc/internal/roots/LightClientRoot";
import { getThreadResources } from "@/utils/threadResources";
import {
    failFlakyStarts,
    flakyStartAttempts
} from "@test/fixtures/lightClient/FlakyStartPrecompile";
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
    startLightClientRoot
} from "@test/fixtures/lightClient/LightClientRootFixture";
import { peer3CallProof } from "@test/fixtures/lightClient/peer3CallProof";
import { peer3PartitionPushes } from "@test/fixtures/lightClient/peer3PartitionPushes";
import { runtimeValueChildren } from "@test/fixtures/node/RuntimeValuePrecompile";
import { workerAnswerPrecompileOwners } from "@test/fixtures/workerAnswerPrecompile";
import { rejectionOf } from "@test/utils/rejectionOf";
import { expect } from "chai";
import { hexlify } from "ethers";
import path from "node:path";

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
        lightClient.subscribed(SUBSCRIPTION, SERVING_NODE).send();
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
            value: {
                encodedBalance: encodeQuantity(
                    BigInt(blocks[LAST_PUSHED].senderBalance)
                )
            },
            source: "pushedState"
        });
    });

    it("leaves to the node a read at a block older than the newest pushed one, and says why: another block", async function () {
        const { lightClient } = await startPushed();

        const answer = await lightClient
            .getStorageAt(contract, "0x14", blocks[LAST_PUSHED].number - 1)
            .request();

        expect(answer).to.deep.include({
            status: "notLocal",
            reason: "otherBlock"
        });
    });

    it("answers a read that needs a node's proof, and says a node proved some of it", async function () {
        const started = await startLightClientRoot();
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

    it("runs a registered precompile in its EVM, in this thread, where the chain holds the code of a contract", async function () {
        const started = await startLightClientRoot(
            undefined,
            undefined,
            "inline",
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
            isMainThread: true
        });
    });

    it("starts no child root of a registered precompile before its first call, and ends none when the root is disposed without one", async function () {
        const workersBefore = getThreadResources().workers;
        const childrenBefore = runtimeValueChildren.length;
        const started = await startLightClientRoot(
            undefined,
            undefined,
            "inline",
            undefined,
            [childRootPrecompileManifest()]
        );
        hostRoot = started.hostRoot;

        // a call that runs no precompile does not start one either
        const { sender: caller, identity, data } = peer3CallProof;
        const answer = await started.lightClient
            .call(encodeLocalCall({ from: caller, to: identity, data }))
            .request();

        expect(answer.status).to.equal("answered");

        expect(runtimeValueChildren.length).to.equal(childrenBefore);
        expect(getThreadResources().workers).to.equal(workersBefore);

        await started.hostRoot.dispose();

        expect(runtimeValueChildren.length).to.equal(childrenBefore);
        expect(getThreadResources().workers).to.equal(workersBefore);
    });

    it("starts the child root of a registered precompile under its own root at the first call, answers through it, and ends it with the root", async function () {
        const workersBefore = getThreadResources().workers;
        const childrenBefore = runtimeValueChildren.length;
        const started = await startLightClientRoot(
            undefined,
            undefined,
            "inline",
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
        expect(runtimeValueChildren.length).to.equal(childrenBefore + 1);
        const child = runtimeValueChildren[childrenBefore];
        expect(child.owner).to.be.instanceOf(LightClientRoot);
        expect(child.owner.children.has(child.child)).to.equal(true);
        expect(getThreadResources().workers).to.equal(workersBefore + 1);

        // the next call runs the child that is there
        const callsAfterFirst = child.calls;
        await started.lightClient
            .call(encodeLocalCall({ from: caller, to: callerContract, data }))
            .request();

        expect(runtimeValueChildren.length).to.equal(childrenBefore + 1);
        expect(child.calls).to.be.greaterThan(callsAfterFirst);

        await started.hostRoot.dispose();

        expect(child.child.isClosed).to.equal(true);
        expect(getThreadResources().workers).to.equal(workersBefore);
    });

    it("starts a registered precompile once for two first calls that come together", async function () {
        const startsBefore = workerAnswerPrecompileOwners.length;
        const started = await startLightClientRoot(
            undefined,
            undefined,
            "inline",
            undefined,
            [answerPrecompileManifest({ delayMs: 200 })]
        );
        hostRoot = started.hostRoot;
        const { sender: caller, callerContract, data } = peer3CallProof;
        const call = () =>
            started.lightClient
                .call(
                    encodeLocalCall({ from: caller, to: callerContract, data })
                )
                .request();

        const answers = await Promise.all([call(), call()]);

        for (const answer of answers) {
            expect(answer.status).to.equal("answered");
            if (answer.status !== "answered" || answer.value.kind !== "return")
                return;
            expect(decodeAnswer(answer.value.data).value).to.equal(
                PRECOMPILE_VALUE
            );
        }
        expect(workerAnswerPrecompileOwners.length).to.equal(startsBefore + 1);
    });

    it("fails the call whose precompile did not start, and starts it again at the next call", async function () {
        const key = "service flaky start";
        const started = await startLightClientRoot(
            undefined,
            undefined,
            "inline",
            undefined,
            [
                answerPrecompileManifest(
                    { key },
                    path.resolve(
                        __dirname,
                        "../fixtures/lightClient/FlakyStartPrecompile.ts"
                    )
                )
            ]
        );
        hostRoot = started.hostRoot;
        const { sender: caller, callerContract, data } = peer3CallProof;
        const call = () =>
            started.lightClient
                .call(
                    encodeLocalCall({ from: caller, to: callerContract, data })
                )
                .request();

        failFlakyStarts(key, true);
        const failed = await call();

        expect(failed.status).to.equal("failed");
        const attemptsAfterFailure = flakyStartAttempts(key);
        expect(attemptsAfterFailure).to.be.greaterThan(0);

        failFlakyStarts(key, false);
        const answered = await call();

        expect(answered.status).to.equal("answered");
        if (answered.status !== "answered" || answered.value.kind !== "return")
            return;
        expect(decodeAnswer(answered.value.data).value).to.equal(
            PRECOMPILE_VALUE
        );
        expect(flakyStartAttempts(key)).to.equal(attemptsAfterFailure + 1);
    });

    it("fails a push that proves nothing it carries, and answers a push that follows no sync as out of order", async function () {
        const started = await startLightClientRoot();
        hostRoot = started.hostRoot;
        const { lightClient } = started;
        lightClient.subscribed(SUBSCRIPTION, SERVING_NODE).send();
        const push = (message: unknown) =>
            lightClient.pushed(SUBSCRIPTION, message, Date.now()).request();

        const unproven = await rejectionOf(push({ not: "a partition" }));
        const unsynced = await push(messages[1]);

        expect(unproven).to.be.instanceOf(Error);
        expect(unsynced.status).to.equal("outOfOrder");
        // the sync that follows is taken
        expect(await push(messages[0])).to.include({ status: "accepted" });
    });

    it("holds a read while the node it was last told serves it has pushed nothing, and reads the first node's pushed state once that serves again", async function () {
        const { lightClient } = await startPushed();
        const read = () => lightClient.getStorageAt(contract, "0x14").request();
        expect(await read()).to.deep.include({
            status: "answered",
            source: "pushedState"
        });

        // another node serves now: what the first one pushed is not read
        const settled: string[] = [];
        lightClient
            .servingChanged({ node: OTHER_NODE, areReadsLeftToNodes: false })
            .send();
        const waiting = read().then((answer) => {
            settled.push("read");
            return answer;
        });
        // a later request's answer shows the read was taken
        await lightClient.ping().request();
        expect(settled).to.deep.equal([]);

        lightClient
            .servingChanged({ node: SERVING_NODE, areReadsLeftToNodes: false })
            .send();
        expect(await waiting).to.deep.include({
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

        const error = await outcome;
        expect(isRootDisposedError(error), String(error)).to.equal(true);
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
