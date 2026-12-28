import { deployFacets } from "../../scripts/V1/deploy";
import {
    createDiamondStateMachine,
    deployLocalMachineWithState,
    encodeMathState,
    replayOnChain
} from "../fixtures/LocalEvmCallGas.fixture";
import type {
    LocalGenesisHook,
    LocalUtilityChecks
} from "@/ADiamondStateMachine";
import { ContractExecutor, EvmStateMachine } from "@/evm";
import { ContractExecutionLog } from "@/evm/contractExecutor/AContractExecutor";
import { LOCAL_EVM_EXECUTION_FAILED } from "@/utils/evmErrorHandler";
import { EVM } from "@ethereumjs/evm";
import {
    SetStateLoggingMathStateMachine__factory,
    LocalDisputeExecutor,
    MathStateMachine__factory
} from "@typechain-types";
import { expect } from "chai";
import { ethers } from "hardhat";

// no test here derives a genesis
const unusedGenesisHook = {} as LocalGenesisHook;

const machineInterface =
    SetStateLoggingMathStateMachine__factory.createInterface();

// The local transition against the manager's replay on chain, each
// over a machine whose storage already holds the same state.
describe("canonical transition classification", function () {
    const participant = ethers.Wallet.createRandom().address;
    const state = encodeMathState({
        number: 5n,
        participants: [participant],
        balances: [3n],
        currentTurnIndex: 0n
    });
    // A transaction by the only participant, its next writer.
    const transactionOf = (data: string) => ({
        header: {
            channelId: ethers.ZeroHash,
            participant,
            forkId: ethers.ZeroHash,
            transactionCnt: 0n,
            timestamp: 0n
        },
        body: { data }
    });
    // `add(1)`: it reads and writes the state's slots inside the budget.
    const addOne = transactionOf(
        machineInterface.encodeFunctionData("add", [1n])
    );

    let facets: string[];
    let executor: ContractExecutor;
    let localDisputeExecutor: LocalDisputeExecutor;
    let localUtilityChecks: LocalUtilityChecks;

    before(async function () {
        const [signer] = await ethers.getSigners();
        facets = await deployFacets(signer);
    });

    beforeEach(async function () {
        executor = new ContractExecutor(
            // the runtime's EVM options
            await EVM.create({
                allowUnlimitedContractSize: true,
                allowUnlimitedInitCodeSize: true
            })
        );
        // One local dispute executor serves every local machine of the test.
        ({ localDisputeExecutor, localUtilityChecks } =
            await createDiamondStateMachine(
                executor,
                ethers.ZeroAddress,
                500_000n
            ));
    });

    afterEach(async function () {
        await executor.dispose();
    });

    // `transaction` on a fresh local machine with `budget` and the state.
    const runLocally = async (
        factory: MathStateMachine__factory,
        budget: bigint,
        transaction: ReturnType<typeof transactionOf>
    ) => {
        const machine = new EvmStateMachine(
            executor,
            await deployLocalMachineWithState(executor, factory, budget, state),
            machineInterface,
            localDisputeExecutor,
            localUtilityChecks,
            unusedGenesisHook
        );
        return { machine, result: await machine.stateTransition(transaction) };
    };

    // The smallest budget the local transition passes with.
    const smallestPassingBudget = async (
        factory: MathStateMachine__factory,
        transaction: ReturnType<typeof transactionOf>
    ) => {
        const passes = async (budget: bigint) =>
            (await runLocally(factory, budget, transaction)).result.success;
        let failing = 0n;
        let passing = 500_000n;
        expect(await passes(passing)).to.equal(true);
        while (passing - failing > 1n) {
            const budget = (failing + passing) / 2n;
            if (await passes(budget)) passing = budget;
            else failing = budget;
        }
        return passing;
    };

    // Whether `transaction` passes in a call of its own. The state's slots are
    // cold there, so at the on-chain cost it runs out of gas and the double
    // check decides.
    const passesPlainRun = async (
        factory: MathStateMachine__factory,
        budget: bigint,
        transaction: ReturnType<typeof transactionOf>
    ) =>
        await executor
            .simulateCall(
                machineInterface.encodeFunctionData("stateTransition", [
                    transaction
                ]),
                await deployLocalMachineWithState(
                    executor,
                    factory,
                    budget,
                    state
                )
            )
            .then(
                () => true,
                () => false
            );

    const stateSetsOf = async (machine: EvmStateMachine) =>
        BigInt(
            (
                await executor.simulateCall(
                    machineInterface.encodeFunctionData("stateSets"),
                    machine.getStateMachineAddress()
                )
            ).returnValue
        );

    it("classifies a transition as the chain does just below, at and above its on-chain cost", async function () {
        const factory = new MathStateMachine__factory();
        const cost = await smallestPassingBudget(factory, addOne);

        const onChain = [];
        for (const budget of [cost - 1n, cost, cost + 1n])
            onChain.push(
                (await replayOnChain(factory, budget, state, addOne, facets))
                    .success
            );
        expect(onChain).to.deep.equal([false, true, true]);
    });

    it("double-checks a failed transition as the chain replays it, leaves the chain's post-state and publishes only the transition's events", async function () {
        const factory = new SetStateLoggingMathStateMachine__factory();
        const cost = await smallestPassingBudget(factory, addOne);
        expect(await passesPlainRun(factory, cost, addOne)).to.equal(false);

        const { machine, result } = await runLocally(factory, cost, addOne);
        const onChain = await replayOnChain(
            factory,
            cost,
            state,
            addOne,
            facets
        );
        expect(result.success).to.equal(true);
        expect(onChain.success).to.equal(true);
        expect(await machine.getState()).to.equal(onChain.postState);

        const published: ContractExecutionLog[] = [];
        machine.processLogs = (logs) => published.push(...(logs ?? []));
        result.successCallback();
        // setting the state emits `StateSet`
        expect(
            published.map((log) => machineInterface.parseLog(log)?.name)
        ).to.deep.equal(["Addition", "Roster"]);
    });

    it("returns the outbound messages of a transition that passes only in the double check", async function () {
        const factory = new MathStateMachine__factory();
        const leave = transactionOf(
            machineInterface.encodeFunctionData("leaveChannel")
        );
        const cost = await smallestPassingBudget(factory, leave);
        expect(await passesPlainRun(factory, cost, leave)).to.equal(false);

        const { machine, result } = await runLocally(factory, cost, leave);

        expect(result.success).to.equal(true);
        expect(
            result.outboundMessages.map((message) => message.participant)
        ).to.deep.equal([participant]);
        expect(await machine.getParticipants()).to.deep.equal([]);
    });

    it("sets the state again only to double-check a failed transition", async function () {
        const factory = new SetStateLoggingMathStateMachine__factory();
        const cost = await smallestPassingBudget(factory, addOne);

        const plain = await runLocally(factory, 500_000n, addOne);
        const doubleChecked = await runLocally(factory, cost, addOne);

        expect(plain.result.success).to.equal(true);
        expect(doubleChecked.result.success).to.equal(true);
        // one from the deployment's state
        expect(await stateSetsOf(plain.machine)).to.equal(1n);
        expect(await stateSetsOf(doubleChecked.machine)).to.equal(2n);
    });

    it("throws a local failure of the double check instead of returning an invalid transition", async function () {
        const { machine } = await runLocally(
            new SetStateLoggingMathStateMachine__factory(),
            500_000n,
            addOne
        );
        await executor.executeCall(
            machineInterface.encodeFunctionData("refuseStateSets"),
            machine.getStateMachineAddress()
        );
        const before = await machine.getState();

        // not the next writer: the plain run fails
        const error = await machine
            .stateTransition({
                ...addOne,
                header: {
                    ...addOne.header,
                    participant: ethers.Wallet.createRandom().address
                }
            })
            .then(
                () => undefined,
                (e: unknown) => e
            );

        expect((error as Error).message).to.include(LOCAL_EVM_EXECUTION_FAILED);
        expect(await machine.getState()).to.equal(before);
    });
});
