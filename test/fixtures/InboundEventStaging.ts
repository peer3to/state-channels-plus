// @spec-test-coverage-ignore: staging of a state machine that emits events for inbound messages, exercised by explicit SnapshotAssemblyService declarations
import * as factory from "../factory";
import type EvmDiamondStateMachine from "@/evm/EvmDiamondStateMachine";
import type { Bytes } from "@/types/types";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { suppressTimeoutChecks } from "@test/fixtures/OlderDisputeStaging";
import { MathStateMachine__factory } from "@typechain-types";
import { ethers } from "ethers";

/** A contract event the application gets: a call the emitting machine received, or the math machine's own event. */
export type EmittedEvent = { call: string } | { result: number } | "Roster";

const machineInterface = MathStateMachine__factory.createInterface();

/**
 * Creation code of a contract in front of the state machine at `target`:
 * each inbound message and transition it gets emits one `Addition` event whose
 * first number is the called function's selector (the other two are zero), then
 * every call runs on `target` and returns its result. So an inbound message
 * emits an event too. Other calls emit nothing: some are read-only.
 */
function emittingFrontCode(target: string): Bytes {
    const topic = machineInterface.getEvent("Addition").topicHash.slice(2);
    const selector = (name: "processInboundMessage" | "stateTransition") =>
        machineInterface.getFunction(name).selector.slice(2);
    const offsetAfter = (code: string) =>
        (code.length / 2).toString(16).padStart(2, "0");

    const select = [
        "60003560e01c80600052", // memory[0..32] = the selector, kept on the stack
        `8063${selector("processInboundMessage")}14`, // is it an inbound message
        `9063${selector("stateTransition")}14`, // or a transition
        "1715" // neither
    ].join("");
    const emit = `7f${topic}60606000a1`; // LOG1(memory[0..96], topic)
    // each jump is 3 bytes: PUSH1 <destination> JUMPI
    const emitting = `${select}60${offsetAfter(`${select}000000${emit}`)}57${emit}`;
    const forward = [
        emitting,
        "5b366000600037", // memory = the calldata
        `60006000366000600073${target.slice(2)}5af1`, // CALL(target)
        "3d600060003e" // memory = its return data
    ].join("");
    const fail = "3d6000fd"; // revert with it on failure
    const runtime = `${forward}60${offsetAfter(`${forward}000000${fail}`)}57${fail}5b3d6000f3`;
    // CODECOPY the runtime behind these 11 bytes and return it
    return `0x60${offsetAfter(runtime)}80600b6000396000f3${runtime}`;
}

/**
 * The next writer assembles its `add(1)` block, which also consumes a pending
 * top-up, on a state machine that emits an event for each of the two calls
 * (`emittingFrontCode`, in front of the writer's own machine). The block's
 * events are then published as at its commit. Returns the application's
 * contract events before and after the publication, in order.
 */
export async function publishBlockWithInboundEvents(
    h: MathPeerTestHarness
): Promise<{
    /** the state machine's number before the block */
    sum: number;
    beforeCommit: EmittedEvent[];
    published: EmittedEvent[];
}> {
    await h.lifecycle.start(3, 1);
    await suppressTimeoutChecks(h, [0, 1, 2]);
    const forkId = h.activeForkId!;
    await h.join.forceInboundJoinWait({
        participant: h.getPeer(0).address,
        observePeerIndices: [0, 1, 2]
    });
    const writer = h.getPeer((await h.query.getNextPeerToWrite()).index);
    const { query } = h.control(writer);
    const height = await query.getNextBlockHeight(forkId).request();
    const timestamp = await query.getClockTimeInSeconds().request();
    const sum = Number(await writer.contractInstance.getSum());
    const target = await h.execOnHost(writer, (sm) =>
        String(
            (
                sm.diamondStateMachine as EvmDiamondStateMachine
            ).getStateMachineAddress()
        )
    );
    const events = await h.execOnHost(
        writer,
        async (sm, args) => {
            const own = sm.diamondStateMachine as EvmDiamondStateMachine;
            const { createdAddress } = await own["contractExecutor"].deploy(
                args.frontCode
            );
            const front = own.withStateMachineAddress(createdAddress!);
            front.setStateManager(sm);
            const seen: (readonly [string, string[]])[] = [];
            sm.events.on("contractEvents", "Addition", (...values: unknown[]) =>
                seen.push(["Addition", values.map(String)])
            );
            sm.events.on("contractEvents", "Roster", () =>
                seen.push(["Roster", []])
            );
            const coordinates = { forkId: args.forkId, height: args.height };
            const previous =
                sm.snapshotAssemblyService.getPreviousStateSnapshotOrThrow(
                    coordinates
                );
            const assembled =
                await sm.snapshotAssemblyService.assembleFromTransaction(
                    coordinates,
                    args.tx,
                    previous,
                    sm.blockProductionService["getPendingInboundMessageBlocks"](
                        previous
                    ),
                    args.timestamp,
                    front
                );
            if (!assembled.success) throw new Error("The block is invalid");
            const beforeCommit = [...seen];
            assembled.successCallback();
            return { beforeCommit, published: seen };
        },
        {
            frontCode: emittingFrontCode(target),
            forkId,
            height,
            timestamp,
            tx: factory.transaction({
                header: {
                    channelId: h.channelId,
                    forkId,
                    transactionCnt: height,
                    participant: writer.address,
                    timestamp
                },
                body: {
                    data: machineInterface.encodeFunctionData("add", [1])
                }
            })
        },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
    return {
        sum,
        beforeCommit: events.beforeCommit.map(readEvent),
        published: events.published.map(readEvent)
    };
}

/** Names the called function of an emitting front's event. */
function readEvent([name, values]: readonly [string, string[]]): EmittedEvent {
    if (name === "Roster") return "Roster";
    const [first, , result] = values;
    const selector = ethers.toBeHex(BigInt(first), 4);
    const called = machineInterface.fragments.find(
        (fragment): fragment is ethers.FunctionFragment =>
            fragment instanceof ethers.FunctionFragment &&
            fragment.selector === selector
    );
    return called ? { call: called.name } : { result: Number(result) };
}
