import { deployFacets } from "../../scripts/V1/deploy";
import {
    createDiamondStateMachine,
    deployLocalMachineWithState,
    encodeMathState,
    replayOnChain
} from "../fixtures/LocalEvmCallGas.fixture";
import type { LocalUtilityChecks } from "@/ADiamondStateMachine";
import { ContractExecutor, EvmStateMachine } from "@/evm";
import { EVM } from "@ethereumjs/evm";
import {
    GasCatchingMathStateMachine__factory,
    LocalDisputeExecutor,
    MathStateMachine__factory
} from "@typechain-types";
import { expect } from "chai";
import { ethers } from "hardhat";

const machineInterface = GasCatchingMathStateMachine__factory.createInterface();

// The canonical local transition against the manager's replay on chain, each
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

    it("classifies a transition as the chain does just below, at and above its on-chain cost", async function () {
        const factory = new MathStateMachine__factory();
        const passesLocally = async (budget: bigint) =>
            (
                await new EvmStateMachine(
                    executor,
                    await deployLocalMachineWithState(
                        executor,
                        factory,
                        budget,
                        state
                    ),
                    machineInterface,
                    localDisputeExecutor,
                    localUtilityChecks
                ).stateTransition(addOne)
            ).success;

        // The smallest budget the canonical local transition passes with.
        let fails = 0n;
        let passes = 500_000n;
        expect(await passesLocally(passes)).to.equal(true);
        while (passes - fails > 1n) {
            const budget = (fails + passes) / 2n;
            if (await passesLocally(budget)) passes = budget;
            else fails = budget;
        }
        const cost = passes;

        const onChain = [];
        for (const budget of [cost - 1n, cost, cost + 1n])
            onChain.push(
                (await replayOnChain(factory, budget, state, addOne, facets))
                    .success
            );
        expect(onChain).to.deep.equal([false, true, true]);

        // In a call of its own the state's slots are cold, so at the
        // on-chain cost the transition runs out of gas there.
        const coldCall = await executor
            .simulateCall(
                machineInterface.encodeFunctionData("stateTransition", [
                    addOne
                ]),
                await deployLocalMachineWithState(
                    executor,
                    factory,
                    cost,
                    state
                )
            )
            .then(
                () => "passes",
                () => "fails"
            );
        expect(coldCall).to.equal("fails");
    });

    it("leaves the chain's post-state after a transition whose result depends on gas", async function () {
        const factory = new GasCatchingMathStateMachine__factory();
        // Reading the number costs about 100 gas warm and 2,100 cold, plus
        // the call's own overhead: 1,500 fits only when the slot is warm.
        const addIfCheap = transactionOf(
            machineInterface.encodeFunctionData("addIfCheap", [1_500n])
        );
        const deployMachine = () =>
            deployLocalMachineWithState(executor, factory, 500_000n, state);

        const local = new EvmStateMachine(
            executor,
            await deployMachine(),
            machineInterface,
            localDisputeExecutor,
            localUtilityChecks
        );
        const { success } = await local.stateTransition(addIfCheap);
        const onChain = await replayOnChain(
            factory,
            500_000n,
            state,
            addIfCheap,
            facets
        );

        expect(success).to.equal(true);
        expect(onChain.success).to.equal(true);
        expect(await local.getState()).to.equal(onChain.postState);
        expect(
            BigInt(
                (
                    await executor.simulateCall(
                        machineInterface.encodeFunctionData("getSum"),
                        local.getStateMachineAddress()
                    )
                ).returnValue
            )
        ).to.equal(6n);
        // In a call of its own the read runs cold and only the turn moves.
        const coldMachine = await deployMachine();
        await executor.executeCall(
            machineInterface.encodeFunctionData("stateTransition", [
                addIfCheap
            ]),
            coldMachine
        );
        expect(
            BigInt(
                (
                    await executor.simulateCall(
                        machineInterface.encodeFunctionData("getSum"),
                        coldMachine
                    )
                ).returnValue
            )
        ).to.equal(5n);
    });
});
