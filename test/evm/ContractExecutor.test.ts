import {
    assertRuntimeClock,
    assertDedicatedExecutorFollowsClock,
    assertLiveInlineClock,
    deployTimestampStorage,
    timestampReader
} from "../fixtures/ExecutorTimestamp.fixture";
import {
    getSimpleNumberStorageDeploymentTransaction,
    getSimpleNumberStorageFactory
} from "../fixtures/SimpleNumberStorage.fixture";
import Clock from "@/Clock";
import { ContractExecutor, type AContractExecutor } from "@/evm";
import { tryDecodeCustomError } from "@/utils/evmErrorHandler";
import { EVM } from "@ethereumjs/evm";
import { Address, bytesToBigInt } from "@ethereumjs/util";
import { expect } from "chai";
import { ethers } from "hardhat";

describe("ContractExecutor", function () {
    let evm: EVM;
    let contractAddress: Address;
    let contractExecutor: AContractExecutor;
    let SimpleNumberStorage: any; // Store the contract factory

    const getUnderlyingDbSize = () => {
        return ((evm.stateManager as any)._trie.database().db as any)._database
            .size;
    };
    const getMixedCaseContractAddress = () =>
        `0x${contractAddress
            .toString()
            .slice(2)
            .split("")
            .map((char, index) =>
                index % 2 === 0 ? char.toUpperCase() : char.toLowerCase()
            )
            .join("")}`;
    const executeContractCall = (data: string | Uint8Array) =>
        contractExecutor.executeCall(data, getMixedCaseContractAddress());
    const simulateContractCall = (data: string | Uint8Array) =>
        contractExecutor.simulateCall(data, getMixedCaseContractAddress());
    // Init code that deploys `runtime` (under 256 bytes) as the contract's code.
    const createInitCode = (runtime: string) => {
        const runtimeSize = ethers
            .dataLength(runtime)
            .toString(16)
            .padStart(2, "0");
        const header = `0x60${runtimeSize}600c60003960${runtimeSize}6000f3`;
        return `${header}${runtime.slice(2)}`;
    };
    const createLogOnlyInitCode = (topic: string) =>
        createInitCode(`0x602a6000527f${topic.slice(2)}60206000a160006000f3`);
    // Runs `probe` between two GAS readings and returns the gas it spent,
    // with the PUSH/POP/GAS around it.
    const createGasProbeInitCode = (probe: string) =>
        createInitCode(`0x5a${probe}5a900360005260206000f3`);
    const probeGas = async (address: string) =>
        BigInt((await contractExecutor.executeCall("0x", address)).returnValue);

    // Deploy the SimpleNumberStorage contract
    before(async function () {
        await Clock.init(ethers.provider);
        evm = await EVM.create();

        SimpleNumberStorage = await getSimpleNumberStorageFactory(ethers);

        const deployTx =
            await getSimpleNumberStorageDeploymentTransaction(ethers);

        // Deploy using EVM
        const deploymentResult = await evm.runCall({
            data: ethers.getBytes(deployTx.data || "0x")
        });

        expect(deploymentResult.createdAddress).to.not.be.undefined;
        contractAddress = deploymentResult.createdAddress!;

        contractExecutor = new ContractExecutor(evm);
    });

    it("should successfully execute a call to get a value", async function () {
        const getValueFunction =
            SimpleNumberStorage.interface.getFunction("getValue");
        const getValueData =
            SimpleNumberStorage.interface.encodeFunctionData(getValueFunction);

        const result = await executeContractCall(getValueData);

        expect(result.returnValue).to.not.be.undefined;
        const returnValue = ethers.hexlify(result.returnValue);
        const decodedValue = ethers.AbiCoder.defaultAbiCoder().decode(
            ["uint256"],
            returnValue
        );
        expect(decodedValue[0]).to.equal(0n); // Default value should be 0
    });

    it("should successfully execute a call to set a value", async function () {
        // Set a value using setValue
        const setValue = 42n;
        const setValueFunction =
            SimpleNumberStorage.interface.getFunction("setValue");
        const setValueData = SimpleNumberStorage.interface.encodeFunctionData(
            setValueFunction,
            [setValue]
        );

        await executeContractCall(setValueData);

        // Get the value to verify it was set
        const getValueFunction =
            SimpleNumberStorage.interface.getFunction("getValue");
        const getValueData =
            SimpleNumberStorage.interface.encodeFunctionData(getValueFunction);

        const result = await executeContractCall(getValueData);
        const returnValue = ethers.hexlify(result.returnValue);
        const decodedValue = ethers.AbiCoder.defaultAbiCoder().decode(
            ["uint256"],
            returnValue
        );
        expect(decodedValue[0]).to.equal(setValue);
    });

    it("should successfully set state using bytes", async function () {
        // Set a value using setState (takes bytes as input)
        const newValue = 99n;
        const encodedValue = ethers.AbiCoder.defaultAbiCoder().encode(
            ["uint256"],
            [newValue]
        );

        const setStateFunction =
            SimpleNumberStorage.interface.getFunction("setState");
        const setStateData = SimpleNumberStorage.interface.encodeFunctionData(
            setStateFunction,
            [encodedValue]
        );

        await executeContractCall(setStateData);

        // Get the value to verify it was set
        const getValueFunction =
            SimpleNumberStorage.interface.getFunction("getValue");
        const getValueData =
            SimpleNumberStorage.interface.encodeFunctionData(getValueFunction);

        const result = await executeContractCall(getValueData);
        const returnValue = ethers.hexlify(result.returnValue);
        const decodedValue = ethers.AbiCoder.defaultAbiCoder().decode(
            ["uint256"],
            returnValue
        );
        expect(decodedValue[0]).to.equal(newValue);
    });

    it("should return RPC-style logs", async function () {
        const contractInterface = new ethers.Interface([
            "event ValueSet(uint256 value)"
        ]);
        const topic = ethers.id("ValueSet(uint256)");
        const deployment = await contractExecutor.deploy(
            createLogOnlyInitCode(topic)
        );

        const result = await contractExecutor.executeCall(
            "0x",
            deployment.createdAddress!
        );
        const [log] = result.logs ?? [];
        expect(log).to.not.be.undefined;
        if (!log) throw new Error("Expected one contract execution log");

        expect(Array.isArray(log)).to.equal(false);
        expect(log.address).to.equal(deployment.createdAddress);
        expect(log.topics).to.deep.equal([topic]);
        expect(log.data).to.equal(
            ethers.AbiCoder.defaultAbiCoder().encode(["uint256"], [42n])
        );

        const parsed = contractInterface.parseLog(log);
        expect(parsed?.name).to.equal("ValueSet");
        expect(parsed?.args[0]).to.equal(42n);
    });

    it("should simulate a mutating call without persisting it", async function () {
        const getValueFunction =
            SimpleNumberStorage.interface.getFunction("getValue");
        const getValueData =
            SimpleNumberStorage.interface.encodeFunctionData(getValueFunction);
        const setValueFunction =
            SimpleNumberStorage.interface.getFunction("setValue");
        const setValueData = SimpleNumberStorage.interface.encodeFunctionData(
            setValueFunction,
            [777n]
        );

        const beforeResult = await executeContractCall(getValueData);
        const beforeValue = ethers.AbiCoder.defaultAbiCoder().decode(
            ["uint256"],
            ethers.hexlify(beforeResult.returnValue)
        )[0];

        await simulateContractCall(setValueData);

        const afterResult = await executeContractCall(getValueData);
        const afterValue = ethers.AbiCoder.defaultAbiCoder().decode(
            ["uint256"],
            ethers.hexlify(afterResult.returnValue)
        )[0];

        expect(afterValue).to.equal(beforeValue);
    });

    it("keeps the EVM journal the same size over many calls and simulations", async function () {
        const setValueFunction =
            SimpleNumberStorage.interface.getFunction("setValue");
        const journal = evm.journal as any;
        const journalSize = () => ({
            diffs: journal.journalDiff.length,
            touched: journal.touched.size,
            journalHeight: journal.journalHeight
        });
        await executeContractCall(
            SimpleNumberStorage.interface.encodeFunctionData(setValueFunction, [
                1n
            ])
        );
        const afterOneCall = journalSize();

        for (let i = 2n; i < 50n; i++) {
            const data = SimpleNumberStorage.interface.encodeFunctionData(
                setValueFunction,
                [i]
            );
            await executeContractCall(data);
            await simulateContractCall(data);
        }

        expect(journalSize()).to.deep.equal(afterOneCall);
        expect(afterOneCall).to.deep.equal({
            diffs: 1,
            touched: 0,
            journalHeight: 0
        });

        await contractExecutor.deploy(
            createLogOnlyInitCode(ethers.id("Deployed()"))
        );
        expect(journalSize()).to.deep.equal(afterOneCall);
    });

    it("starts every call with the slots an earlier call read cold", async function () {
        // PUSH1 0, SLOAD, POP: a cold SLOAD costs 2,100 and a warm one 100,
        // plus 3 + 2 + 2 for PUSH1, POP and the closing GAS.
        const probe = await contractExecutor.deploy(
            createGasProbeInitCode("60005450")
        );

        expect(await probeGas(String(probe.createdAddress))).to.equal(2_107n);
        expect(await probeGas(String(probe.createdAddress))).to.equal(2_107n);
    });

    it("starts every call with its origin, its target and the built-in precompiles warm", async function () {
        // ORIGIN, BALANCE, POP; ADDRESS, BALANCE, POP; then a STATICCALL to
        // sha256 (0x02) with no input and POP. Warm, each BALANCE and the
        // call's access cost 100 and sha256 60; the opcodes around them cost
        // 2 + 2 + 2 + 2 + 4 * 3 + 3 + 2 + 2 + 2 (ORIGIN, POP, ADDRESS, POP,
        // the four zero PUSH1, PUSH1 2, GAS, POP and the closing GAS). Each
        // cold one would cost 2,500 more.
        const probe = await contractExecutor.deploy(
            createGasProbeInitCode("323150303150600060006000600060025afa50")
        );

        expect(await probeGas(String(probe.createdAddress))).to.equal(389n);
        expect(await probeGas(String(probe.createdAddress))).to.equal(389n);
    });

    it("starts every call with an integrator's custom precompile warm", async function () {
        const executor = new ContractExecutor(
            await EVM.create({
                customPrecompiles: [
                    {
                        address: Address.fromString(
                            "0x0000000000000000000000000000000000001000"
                        ),
                        function: async () => ({
                            executionGasUsed: 0n,
                            returnValue: new Uint8Array()
                        })
                    }
                ]
            })
        );
        // A STATICCALL to 0x1000 with no input and POP: the warm access costs
        // 100, and the four zero PUSH1, PUSH2, GAS, POP and the closing GAS
        // 4 * 3 + 3 + 2 + 2 + 2.
        const address = String(
            (
                await executor.deploy(
                    createGasProbeInitCode("60006000600060006110005afa50")
                )
            ).createdAddress
        );
        const gas = async () =>
            BigInt((await executor.executeCall("0x", address)).returnValue);

        expect(await gas()).to.equal(121n);
        expect(await gas()).to.equal(121n);
    });

    it("drops the writes of a call or simulation an EVM-thrown error ended and keeps working", async function () {
        const precompileAddress = Address.fromString(
            "0x0000000000000000000000000000000000001000"
        );
        let rejectPrecompile = false;
        const throwingEvm = await EVM.create({
            customPrecompiles: [
                {
                    address: precompileAddress,
                    function: async () => {
                        if (rejectPrecompile)
                            throw new Error("precompile rejected");
                        return {
                            executionGasUsed: 0n,
                            returnValue: new Uint8Array()
                        };
                    }
                }
            ]
        });
        const executor = new ContractExecutor(throwingEvm);
        // SSTORE(0, CALLDATALOAD(0)), then CALL the precompile with no input.
        const runtime = `0x600035600055600060006000600060007300${"00".repeat(17)}10005af15000`;
        const address = String(
            (await executor.deploy(createInitCode(runtime))).createdAddress
        );
        const word = (value: bigint) =>
            ethers.AbiCoder.defaultAbiCoder().encode(["uint256"], [value]);
        const slot = async () =>
            bytesToBigInt(
                await throwingEvm.stateManager.getContractStorage(
                    Address.fromString(address),
                    new Uint8Array(32)
                )
            );

        await executor.executeCall(word(7n), address);
        rejectPrecompile = true;
        let error: unknown;
        await executor.executeCall(word(9n), address).catch((e) => {
            error = e;
        });

        expect(String(error)).to.contain("precompile rejected");
        expect(await slot()).to.equal(7n);
        expect((throwingEvm.journal as any).journalHeight).to.equal(0);
        // a simulation's open frames sit above its own checkpoint
        error = undefined;
        await executor.simulateCall(word(10n), address).catch((e) => {
            error = e;
        });
        expect(String(error)).to.contain("precompile rejected");
        expect(await slot()).to.equal(7n);
        expect((throwingEvm.journal as any).journalHeight).to.equal(0);
        rejectPrecompile = false;
        await executor.executeCall(word(11n), address);
        expect(await slot()).to.equal(11n);
    });

    it("should not expand the underlying EVM DB on simulated mutating calls", async function () {
        const setValueFunction =
            SimpleNumberStorage.interface.getFunction("setValue");
        const setValueData = SimpleNumberStorage.interface.encodeFunctionData(
            setValueFunction,
            [1_000_001n]
        );

        const dbSizeBefore = getUnderlyingDbSize();

        await simulateContractCall(setValueData);

        expect(getUnderlyingDbSize()).to.equal(dbSizeBefore);
    });

    it("should expand the underlying EVM DB on canonical mutating calls", async function () {
        const setValueFunction =
            SimpleNumberStorage.interface.getFunction("setValue");
        const setValueData = SimpleNumberStorage.interface.encodeFunctionData(
            setValueFunction,
            [1_000_002n]
        );

        const dbSizeBefore = getUnderlyingDbSize();

        await executeContractCall(setValueData);

        expect(getUnderlyingDbSize()).to.be.greaterThan(dbSizeBefore);
    });

    it("should make simulations wait while a canonical call holds the mutex", async function () {
        const evmWithPatchedRunCall = evm as EVM & {
            runCall: (...args: any[]) => ReturnType<EVM["runCall"]>;
        };
        const originalRunCall = evmWithPatchedRunCall.runCall.bind(evm);
        let releaseCanonicalCall!: () => void;
        let canonicalCallStarted = false;
        const canonicalCallStartedPromise = new Promise<void>((resolve) => {
            evmWithPatchedRunCall.runCall = async (...args: any[]) => {
                if (!canonicalCallStarted) {
                    canonicalCallStarted = true;
                    resolve();
                    await new Promise<void>((release) => {
                        releaseCanonicalCall = release;
                    });
                }

                return await originalRunCall(...args);
            };
        });

        const getValueFunction =
            SimpleNumberStorage.interface.getFunction("getValue");
        const getValueData =
            SimpleNumberStorage.interface.encodeFunctionData(getValueFunction);
        const setValueFunction =
            SimpleNumberStorage.interface.getFunction("setValue");
        const setValueData = SimpleNumberStorage.interface.encodeFunctionData(
            setValueFunction,
            [888n]
        );

        const canonicalCall = executeContractCall(setValueData);
        await canonicalCallStartedPromise;
        let simulationCompleted = false;
        const simulation = simulateContractCall(getValueData).then((result) => {
            simulationCompleted = true;
            return result;
        });

        try {
            await new Promise((resolve) => setTimeout(resolve, 100));
            expect(simulationCompleted).to.equal(false);
        } finally {
            releaseCanonicalCall();
            await canonicalCall;
            evmWithPatchedRunCall.runCall = originalRunCall;
        }

        expect((await simulation).returnValue).to.not.be.undefined;
    });

    it("should simulate from the committed state after a canonical call releases", async function () {
        const getValueFunction =
            SimpleNumberStorage.interface.getFunction("getValue");
        const getValueData =
            SimpleNumberStorage.interface.encodeFunctionData(getValueFunction);
        const setValueFunction =
            SimpleNumberStorage.interface.getFunction("setValue");
        const initialValue = 321n;
        const nextValue = 999n;
        const setInitialValueData =
            SimpleNumberStorage.interface.encodeFunctionData(setValueFunction, [
                initialValue
            ]);
        const setNextValueData =
            SimpleNumberStorage.interface.encodeFunctionData(setValueFunction, [
                nextValue
            ]);

        await executeContractCall(setInitialValueData);

        const evmWithPatchedRunCall = evm as EVM & {
            runCall: (...args: any[]) => ReturnType<EVM["runCall"]>;
        };
        const originalRunCall = evmWithPatchedRunCall.runCall.bind(evm);
        let releaseCanonicalCall!: () => void;
        const canonicalLiveStateUpdated = new Promise<void>((resolve) => {
            evmWithPatchedRunCall.runCall = async (...args: any[]) => {
                const result = await originalRunCall(...args);
                resolve();
                await new Promise<void>((release) => {
                    releaseCanonicalCall = release;
                });
                return result;
            };
        });

        const canonicalCall = executeContractCall(setNextValueData);
        await canonicalLiveStateUpdated;
        let simulationCompleted = false;
        const simulation = simulateContractCall(getValueData).then((result) => {
            simulationCompleted = true;
            return result;
        });

        try {
            await new Promise((resolve) => setTimeout(resolve, 100));
            expect(simulationCompleted).to.equal(false);
        } finally {
            releaseCanonicalCall();
            await canonicalCall;
            evmWithPatchedRunCall.runCall = originalRunCall;
        }

        const resultAfterCanonicalRelease = await simulation;
        const valueAfterCanonicalRelease =
            ethers.AbiCoder.defaultAbiCoder().decode(
                ["uint256"],
                ethers.hexlify(resultAfterCanonicalRelease.returnValue)
            )[0];

        expect(valueAfterCanonicalRelease).to.equal(nextValue);
    });

    it("should serialize detached simulations", async function () {
        const evmWithPatchedRunCall = evm as EVM & {
            runCall: (...args: any[]) => ReturnType<EVM["runCall"]>;
        };
        const originalRunCall = evmWithPatchedRunCall.runCall.bind(evm);
        let activeRunCalls = 0;
        let maxActiveRunCalls = 0;

        evmWithPatchedRunCall.runCall = async (...args: any[]) => {
            activeRunCalls += 1;
            maxActiveRunCalls = Math.max(maxActiveRunCalls, activeRunCalls);

            try {
                await new Promise((resolve) => setTimeout(resolve, 5));
                return await originalRunCall(...args);
            } finally {
                activeRunCalls -= 1;
            }
        };

        const getValueFunction =
            SimpleNumberStorage.interface.getFunction("getValue");
        const getValueData =
            SimpleNumberStorage.interface.encodeFunctionData(getValueFunction);

        try {
            await Promise.all(
                Array.from({ length: 30 }, () =>
                    simulateContractCall(getValueData)
                )
            );
        } finally {
            evmWithPatchedRunCall.runCall = originalRunCall;
        }

        expect(maxActiveRunCalls).to.equal(1);
    });

    it("should serialize many detached canonical increments and simulations without corrupting state", async function () {
        const setValueFunction =
            SimpleNumberStorage.interface.getFunction("setValue");
        const incrementFunction =
            SimpleNumberStorage.interface.getFunction("increment");
        const getValueFunction =
            SimpleNumberStorage.interface.getFunction("getValue");
        const getValueData =
            SimpleNumberStorage.interface.encodeFunctionData(getValueFunction);
        const incrementData =
            SimpleNumberStorage.interface.encodeFunctionData(incrementFunction);
        const canonicalIncrementCount = 20;
        const simulationIncrementCount = 40;
        const initialValue = 10_000n;
        const setInitialValueData =
            SimpleNumberStorage.interface.encodeFunctionData(setValueFunction, [
                initialValue
            ]);

        await executeContractCall(setInitialValueData);

        const initialResult = await executeContractCall(getValueData);
        const valueBeforeIncrements = ethers.AbiCoder.defaultAbiCoder().decode(
            ["uint256"],
            ethers.hexlify(initialResult.returnValue)
        )[0];
        expect(valueBeforeIncrements).to.equal(initialValue);

        const dbSizeBefore = getUnderlyingDbSize();
        const expectedFinalValue =
            initialValue + BigInt(canonicalIncrementCount);

        const simulatedIncrementResult =
            await simulateContractCall(incrementData);
        const simulatedIncrementReturnValue = ethers.hexlify(
            simulatedIncrementResult.returnValue
        );
        const simulatedIncrementValue =
            ethers.AbiCoder.defaultAbiCoder().decode(
                ["uint256"],
                simulatedIncrementReturnValue
            )[0];
        expect(simulatedIncrementValue).to.equal(initialValue + 1n);

        const canonicalWrites = Array.from(
            { length: canonicalIncrementCount },
            () => executeContractCall(incrementData)
        );
        const simulatedWrites = Array.from(
            { length: simulationIncrementCount },
            () => simulateContractCall(incrementData)
        );
        const [, simulatedResults] = await Promise.all([
            Promise.all(canonicalWrites),
            Promise.all(simulatedWrites)
        ]);

        for (const result of simulatedResults) {
            const value = ethers.AbiCoder.defaultAbiCoder().decode(
                ["uint256"],
                ethers.hexlify(result.returnValue)
            )[0];
            expect(value).to.equal(expectedFinalValue + 1n);
        }

        const finalResult = await executeContractCall(getValueData);
        const finalValue = ethers.AbiCoder.defaultAbiCoder().decode(
            ["uint256"],
            ethers.hexlify(finalResult.returnValue)
        )[0];

        expect(finalValue).to.equal(expectedFinalValue);
        expect(finalValue).to.not.equal(
            initialValue +
                BigInt(canonicalIncrementCount + simulationIncrementCount)
        );
        expect(getUnderlyingDbSize()).to.be.greaterThan(dbSizeBefore);
    });

    it("should serialize canonical detached calls before entering evm.runCall", async function () {
        const evmWithPatchedRunCall = evm as EVM & {
            runCall: (...args: any[]) => ReturnType<EVM["runCall"]>;
        };
        const originalRunCall = evmWithPatchedRunCall.runCall.bind(evm);
        let activeRunCalls = 0;
        let maxActiveRunCalls = 0;

        evmWithPatchedRunCall.runCall = async (...args: any[]) => {
            activeRunCalls += 1;
            maxActiveRunCalls = Math.max(maxActiveRunCalls, activeRunCalls);

            try {
                await new Promise((resolve) => setTimeout(resolve, 5));
                return await originalRunCall(...args);
            } finally {
                activeRunCalls -= 1;
            }
        };

        const getValueFunction =
            SimpleNumberStorage.interface.getFunction("getValue");
        const getValueData =
            SimpleNumberStorage.interface.encodeFunctionData(getValueFunction);
        const setValueFunction =
            SimpleNumberStorage.interface.getFunction("setValue");

        try {
            const calls = Array.from({ length: 30 }, (_, index) => {
                if (index % 3 === 0) {
                    return executeContractCall(getValueData);
                }

                const setValueData =
                    SimpleNumberStorage.interface.encodeFunctionData(
                        setValueFunction,
                        [BigInt(index)]
                    );
                return executeContractCall(setValueData);
            });

            await Promise.all(calls);
        } finally {
            evmWithPatchedRunCall.runCall = originalRunCall;
        }

        expect(maxActiveRunCalls).to.equal(1);
    });

    it("should throw an error for invalid function calls", async function () {
        // Function signature that doesn't exist
        const invalidFunctionData = "0xffffffff";

        try {
            await executeContractCall(invalidFunctionData);
            // Should not reach here
            expect.fail("Expected call to fail");
        } catch (error: any) {
            // basic error message
            expect(error.message).to.include(
                "Local EVM execution failed: revert"
            );
        }
    });

    it("should properly decode Solidity revert errors", async function () {
        // Call a function that reverts with a custom error message
        const errorMessage = "Custom test error message";
        const revertFunction =
            SimpleNumberStorage.interface.getFunction("revertWithMessage");
        const revertFunctionData =
            SimpleNumberStorage.interface.encodeFunctionData(revertFunction, [
                errorMessage
            ]);

        try {
            await executeContractCall(revertFunctionData);
            // Should not reach here
            expect.fail("Expected the function to revert");
        } catch (error: any) {
            // custom error
            const customError = tryDecodeCustomError(error);
            expect(customError).to.not.be.null;
            expect(customError!.errorDescription.name).to.equal("Error");
            expect(customError!.errorDescription.args).to.have.length(1);
            expect(customError!.errorDescription.args[0]).to.equal(
                errorMessage
            );
            expect(customError!.originalError.message).to.equal(
                "Local EVM execution failed: Error"
            );
        }
    });

    describe("ambient block time", function () {
        it("a bare executor stamps exactly its clock source's value", async function () {
            const bare = new ContractExecutor(await EVM.create(), undefined, {
                clock: () => 1_234_567
            });
            try {
                expect(await (await timestampReader(bare))()).to.equal(
                    1_234_567
                );
            } finally {
                await bare.dispose();
            }
        });

        it("the runtime inline executor observes the adjusted Clock and advances", async function () {
            await assertRuntimeClock(false, ethers.provider);
        });

        it("the runtime dedicated executor observes the adjusted Clock and advances", async function () {
            await assertRuntimeClock(true, ethers.provider);
        });

        it("the runtime dedicated executor follows the Clock forward onto a new block", async function () {
            await assertDedicatedExecutorFollowsClock(
                "forward",
                ethers.provider
            );
        });

        it("the runtime dedicated executor follows a replacement Clock's own time", async function () {
            await assertDedicatedExecutorFollowsClock(
                "replacement",
                ethers.provider
            );
        });

        it("a closed runtime dedicated executor no longer follows the Clock", async function () {
            await assertDedicatedExecutorFollowsClock(
                "closed",
                ethers.provider
            );
        });

        it("deployment records the supplied timestamp in constructor storage", async function () {
            const executor = new ContractExecutor(
                await EVM.create(),
                undefined,
                { clock: () => 1_234_567 }
            );
            try {
                const address = await deployTimestampStorage(executor, true);
                expect(
                    BigInt(
                        (await executor.executeCall("0x", address)).returnValue
                    )
                ).to.equal(1_234_567n);
            } finally {
                await executor.dispose();
            }
        });

        it("simulation observes the supplied timestamp without persisting its storage write", async function () {
            const vm = await EVM.create();
            const executor = new ContractExecutor(vm, undefined, {
                clock: () => 1_234_567
            });
            try {
                const address = await deployTimestampStorage(executor, false);
                const before = await vm.stateManager.getStateRoot();
                expect(
                    BigInt(
                        (await executor.simulateCall("0x", address)).returnValue
                    )
                ).to.equal(1_234_567n);
                expect(await vm.stateManager.getStateRoot()).to.deep.equal(
                    before
                );
                await executor.executeCall("0x", address);
                expect(await vm.stateManager.getStateRoot()).to.not.deep.equal(
                    before
                );
            } finally {
                await executor.dispose();
            }
        });
    });
});

describe("SDK executor live Clock", () => {
    it("reads a changed shared Clock after inline executor construction", async () => {
        await assertLiveInlineClock(ethers.provider);
    });
});
