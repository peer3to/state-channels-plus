import {
    BUDGET_ABOVE_DEFAULT,
    INPUT_ABOVE_DEFAULT_CALL_GAS,
    addOneCalldata,
    createDiamondStateMachine,
    deployLocalMachineWithState,
    deployMathMachine,
    encodeMathState
} from "../fixtures/LocalEvmCallGas.fixture";
import { ContractExecutor } from "@/evm";
import { ContractExecutionLog } from "@/evm/contractExecutor/AContractExecutor";
import { LOCAL_EVM_EXECUTION_FAILED } from "@/utils/evmErrorHandler";
import { EVM } from "@ethereumjs/evm";
import {
    corruptNextSdkExecutorRequest,
    createSdkOwnedExecutor,
    disposeSdkExecutorFixtures
} from "@test/fixtures/node/SdkExecutorFixture";
import {
    MathStateMachine__factory,
    SetStateLoggingMathStateMachine__factory
} from "@typechain-types";
import { expect } from "chai";
import { ethers } from "ethers";

// The Math machine's transition budget in the harness.
const DEFAULT_BUDGET = 500_000n;

// Only a failure inside the machine, within the transition's full budget, is
// a verdict on the transaction and may become a fraud proof; every other
// failure is thrown.
describe("stateTransition verdicts", function () {
    afterEach(disposeSdkExecutorFixtures);

    // the runtime's EVM options
    const runtimeEvm = () =>
        EVM.create({
            allowUnlimitedContractSize: true,
            allowUnlimitedInitCodeSize: true
        });

    it("stateTransition returns a passing transition's messages and leaves its state", async function () {
        const executor = new ContractExecutor(await runtimeEvm());
        const machine = await deployMathMachine(executor, DEFAULT_BUDGET);
        const stateMachine = await createDiamondStateMachine(
            executor,
            machine.address,
            DEFAULT_BUDGET
        );
        const participant = machine.addOneTransaction.header.participant;
        const result = await stateMachine.stateTransition({
            ...machine.addOneTransaction,
            body: {
                data: MathStateMachine__factory.createInterface().encodeFunctionData(
                    "leaveChannel"
                )
            }
        });
        expect(result.success).to.equal(true);
        expect(result.outboundMessages).to.have.length(1);
        expect(result.outboundMessages[0].participant).to.equal(participant);
        expect(await stateMachine.getParticipants()).to.deep.equal([]);
    });

    it("stateTransition throws an out-of-gas of the call's own frame instead of returning an invalid transition", async function () {
        const executor = new ContractExecutor(await runtimeEvm());
        const machine = await deployMathMachine(executor, DEFAULT_BUDGET);
        const stateMachine = await createDiamondStateMachine(
            executor,
            machine.address,
            DEFAULT_BUDGET
        );
        // copying the input exhausts the call before the stipend check
        const error = await stateMachine
            .stateTransition({
                ...machine.addOneTransaction,
                body: { data: addOneCalldata(INPUT_ABOVE_DEFAULT_CALL_GAS) }
            })
            .then(
                () => undefined,
                (e: unknown) => e
            );
        expect((error as Error).message).to.include(LOCAL_EVM_EXECUTION_FAILED);
        expect(await machine.sum()).to.equal(0n);
    });

    it("stateTransition returns an invalid transition for a transition that reverts", async function () {
        const executor = new ContractExecutor(await runtimeEvm());
        const machine = await deployMathMachine(executor, DEFAULT_BUDGET);
        const stateMachine = await createDiamondStateMachine(
            executor,
            machine.address,
            DEFAULT_BUDGET
        );
        const result = await stateMachine.stateTransition({
            ...machine.addOneTransaction,
            header: {
                ...machine.addOneTransaction.header,
                participant: ethers.Wallet.createRandom().address
            }
        });
        expect(result.success).to.equal(false);
        expect(result.outboundMessages).to.deep.equal([]);
        expect(await machine.sum()).to.equal(0n);
    });

    it("stateTransition throws a refusal to run under-funded instead of returning an invalid transition", async function () {
        const executor = new ContractExecutor(await runtimeEvm());
        const machine = await deployMathMachine(executor, BUDGET_ABOVE_DEFAULT);
        const stateMachine = await createDiamondStateMachine(
            executor,
            machine.address,
            BUDGET_ABOVE_DEFAULT
        );
        const error = await stateMachine
            .stateTransition(machine.addOneTransaction)
            .then(
                () => undefined,
                (e: unknown) => e
            );
        expect((error as Error).message).to.include(
            "ErrorInsufficientGasForStateTransition"
        );
        expect(await machine.sum()).to.equal(0n);
    });

    it("stateTransition throws a failed executor connection instead of returning an invalid transition", async function () {
        const executor = await createSdkOwnedExecutor({
            dedicatedThread: false
        });
        const machine = await deployMathMachine(executor, DEFAULT_BUDGET);
        const stateMachine = await createDiamondStateMachine(
            executor,
            machine.address,
            DEFAULT_BUDGET
        );
        const control = corruptNextSdkExecutorRequest(executor, "executeCall");
        try {
            const error = await stateMachine
                .stateTransition(machine.addOneTransaction)
                .then(
                    () => undefined,
                    (e: unknown) => e
                );
            expect(error).to.be.instanceOf(Error);
            expect((error as Error).message).to.not.include(
                LOCAL_EVM_EXECUTION_FAILED
            );
        } finally {
            control.dispose();
        }
        expect(await machine.sum()).to.equal(0n);
    });

    it("stateTransition publishes only the events of the transition, not those of setting its state", async function () {
        const executor = new ContractExecutor(await runtimeEvm());
        const participant = ethers.Wallet.createRandom().address;
        const address = await deployLocalMachineWithState(
            executor,
            new SetStateLoggingMathStateMachine__factory(),
            DEFAULT_BUDGET,
            encodeMathState({
                number: 0n,
                participants: [participant],
                balances: [0n],
                currentTurnIndex: 0n
            })
        );
        const stateMachine = await createDiamondStateMachine(
            executor,
            address,
            DEFAULT_BUDGET
        );
        const published: ContractExecutionLog[] = [];
        stateMachine.processLogs = (logs) => published.push(...(logs ?? []));
        const result = await stateMachine.stateTransition({
            header: {
                channelId: ethers.ZeroHash,
                participant,
                forkId: ethers.ZeroHash,
                transactionCnt: 0n,
                timestamp: 0n
            },
            body: { data: addOneCalldata() }
        });
        expect(result.success).to.equal(true);
        result.successCallback();

        const machineInterface =
            SetStateLoggingMathStateMachine__factory.createInterface();
        const names = published.map(
            (log) => machineInterface.parseLog(log)?.name
        );
        expect(names).to.deep.equal(["Addition", "Roster"]);
    });
});
