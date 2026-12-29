import {
    createDiamondStateMachine,
    deployMathMachine
} from "../fixtures/LocalEvmCallGas.fixture";
import { LOCAL_UTILITY_CHECKS } from "@/ADiamondStateMachine";
import { ContractExecutor } from "@/evm";
import { Codec, Type } from "@/utils";
import { EVM } from "@ethereumjs/evm";
import * as factory from "@test/factory";
import {
    LocalDisputeExecutor__factory,
    UtilityFacet__factory
} from "@typechain-types";
import { expect } from "chai";
import { ethers } from "ethers";

// The Math machine's transition budget in the harness.
const DEFAULT_BUDGET = 500_000n;

// The local contracts the runtime binds, deployed into a local VM through the
// production factory.
async function createLocalContracts() {
    const executor = new ContractExecutor(
        // the runtime's EVM options: the local contracts exceed EIP-170/3860
        await EVM.create({
            allowUnlimitedContractSize: true,
            allowUnlimitedInitCodeSize: true
        })
    );
    const machine = await deployMathMachine(executor, DEFAULT_BUDGET);
    const stateMachine = await createDiamondStateMachine(
        executor,
        machine.address,
        DEFAULT_BUDGET
    );
    return {
        localDisputeExecutor: stateMachine.localDisputeExecutor,
        localUtilityChecks: stateMachine.localUtilityChecks
    };
}

function functionNames(abi: ethers.InterfaceAbi): string[] {
    return ethers.Interface.from(abi)
        .fragments.filter((fragment) => fragment.type === "function")
        .map((fragment) => (fragment as ethers.FunctionFragment).name)
        .sort();
}

describe("local dispute executor binding", function () {
    it("declares exactly the nine functions that run the state machine", function () {
        expect(functionNames(LocalDisputeExecutor__factory.abi)).to.deep.equal([
            "computeDisputeOutputSnapshotData",
            "computeDisputeOutputState",
            "isDisputeOutputCorrect",
            "isInvalidBlockStructureInStateProof",
            "reduceOutputToSnapshotData",
            "replayStateTransition",
            "runStateTransition",
            "verifyOutboundMessageBlocks",
            "verifyOutboundRunAboveAnchor"
        ]);
    });

    it("declares no chain getter, which would read the executor's empty storage", function () {
        const names = functionNames(LocalDisputeExecutor__factory.abi);

        expect(names).to.not.include("getStateSnapshot");
        expect(names).to.not.include("getParticipants");
    });

    describe("local UtilityFacet pure checks", function () {
        it("every check the binding offers is a pure function of the UtilityFacet ABI", function () {
            const utilityInterface = UtilityFacet__factory.createInterface();

            expect(
                LOCAL_UTILITY_CHECKS.map((name) => [
                    name,
                    utilityInterface.getFunction(name)?.stateMutability
                ])
            ).to.deep.equal(LOCAL_UTILITY_CHECKS.map((name) => [name, "pure"]));
        });

        it("hasDisputeReason: a self-removal dispute has a reason", async function () {
            const { localUtilityChecks } = await createLocalContracts();
            const { input } = factory.dispute({
                input: { selfRemovals: [ethers.ZeroAddress] }
            });

            expect(
                await localUtilityChecks.hasDisputeReason(
                    input,
                    factory.stateSnapshot().toStruct()
                )
            ).to.equal(true);
        });

        it("hasDisputeReason: a dispute with no timeout, slash, self-removal, forced inbound or window requirement has none", async function () {
            const { localUtilityChecks } = await createLocalContracts();
            const { input } = factory.dispute();

            expect(
                await localUtilityChecks.hasDisputeReason(
                    input,
                    factory.stateSnapshot().toStruct()
                )
            ).to.equal(false);
        });

        it("isDisputeInboundAnchorBehindLatestState: an inbound height below the snapshot's is behind", async function () {
            const { localUtilityChecks } = await createLocalContracts();
            const snapshot = factory.stateSnapshot({
                snapshotData: { latestInboundMessageBlockHeight: 5n }
            });
            const { input, ...rest } = factory.dispute({
                input: {
                    latestStateSnapshotHash: snapshot.hash,
                    forkId: snapshot.snapshotDataHash,
                    // the proof's latest block commits the snapshot (an empty proof is invalid)
                    stateProof: {
                        milestones: [
                            {
                                blockConfirmations: [
                                    factory.blockConfirmation({
                                        signedBlock: factory.signedBlock({
                                            encodedBlock: factory
                                                .block({
                                                    header: {
                                                        transactionCnt: 1
                                                    },
                                                    stateSnapshotHash:
                                                        snapshot.hash
                                                })
                                                .encode()
                                        })
                                    })
                                ]
                            }
                        ]
                    },
                    lastInboundMessageBlockHeight: 4
                }
            });

            expect(
                await localUtilityChecks.isDisputeInboundAnchorBehindLatestState(
                    { input, ...rest },
                    snapshot.toStruct()
                )
            ).to.equal(true);
        });

        it("isDisputeInboundAnchorBehindLatestState: the snapshot's own inbound height and hash are not behind", async function () {
            const { localUtilityChecks } = await createLocalContracts();
            const snapshot = factory.stateSnapshot({
                snapshotData: { latestInboundMessageBlockHeight: 5n }
            });
            const { input, ...rest } = factory.dispute({
                input: {
                    latestStateSnapshotHash: snapshot.hash,
                    forkId: snapshot.snapshotDataHash,
                    // the proof's latest block commits the snapshot (an empty proof is invalid)
                    stateProof: {
                        milestones: [
                            {
                                blockConfirmations: [
                                    factory.blockConfirmation({
                                        signedBlock: factory.signedBlock({
                                            encodedBlock: factory
                                                .block({
                                                    header: {
                                                        transactionCnt: 1
                                                    },
                                                    stateSnapshotHash:
                                                        snapshot.hash
                                                })
                                                .encode()
                                        })
                                    })
                                ]
                            }
                        ]
                    },
                    lastInboundMessageBlockHeight: 5,
                    latestInboundMessageBlockHash:
                        snapshot.toStruct().snapshotData
                            .latestInboundMessageBlockHash
                }
            });

            expect(
                await localUtilityChecks.isDisputeInboundAnchorBehindLatestState(
                    { input, ...rest },
                    snapshot.toStruct()
                )
            ).to.equal(false);
        });

        it("isBlockAuthorParticipant: the author of a block is a participant of the previous snapshot", async function () {
            const { localUtilityChecks } = await createLocalContracts();
            const previous = factory.stateSnapshot();
            const block = factory.block({
                header: {
                    participant:
                        previous.toStruct().snapshotData.participants[0]
                }
            });

            expect(
                await localUtilityChecks.isBlockAuthorParticipant(
                    block.blockStruct,
                    previous.toStruct(),
                    factory.stateSnapshot().toStruct()
                )
            ).to.equal(true);
        });

        it("isBlockAuthorParticipant: an author in neither snapshot is not a participant", async function () {
            const { localUtilityChecks } = await createLocalContracts();
            const block = factory.block({
                header: { participant: factory.randomAddress() }
            });

            expect(
                await localUtilityChecks.isBlockAuthorParticipant(
                    block.blockStruct,
                    factory.stateSnapshot().toStruct(),
                    factory.stateSnapshot().toStruct()
                )
            ).to.equal(false);
        });
    });

    describe("local dispute executor delegation", function () {
        it("verifyOutboundMessageBlocks: an empty run between equal snapshots is valid", async function () {
            const { localDisputeExecutor } = await createLocalContracts();
            const { snapshotData } = factory.stateSnapshot().toStruct();

            expect(
                await localDisputeExecutor.verifyOutboundMessageBlocks.staticCall(
                    [],
                    snapshotData,
                    snapshotData
                )
            ).to.equal(true);
        });

        it("verifyOutboundMessageBlocks: a run whose balances sum to the upper snapshot's total is valid", async function () {
            const { localDisputeExecutor } = await createLocalContracts();
            const lower = factory.stateSnapshot().toStruct().snapshotData;
            const messageBlock = {
                previousBlockHash: lower.latestOutboundMessageBlockHash,
                blockHeight:
                    BigInt(lower.latestOutboundMessageBlockHeight) + 1n,
                messages: [
                    {
                        messageType: ethers.id("EXIT"),
                        participant: factory.randomAddress(),
                        balance: { amount: 7n, data: "0x" },
                        data: "0x"
                    }
                ],
                totalBalance: { amount: 7n, data: "0x" },
                timestamp: 0n
            };
            const upper = {
                ...lower,
                latestOutboundMessageBlockHash: ethers.keccak256(
                    Codec.encode(messageBlock, Type.MessageBlock) as string
                ),
                latestOutboundMessageBlockHeight: messageBlock.blockHeight,
                totalWithdrawals: {
                    amount: BigInt(lower.totalWithdrawals.amount) + 7n,
                    data: "0x"
                }
            };

            expect(
                await localDisputeExecutor.verifyOutboundMessageBlocks.staticCall(
                    [messageBlock],
                    lower,
                    upper
                )
            ).to.equal(true);
        });

        it("verifyOutboundMessageBlocks: a run that does not reach the upper snapshot's outbound head is invalid", async function () {
            const { localDisputeExecutor } = await createLocalContracts();
            const lower = factory.stateSnapshot().toStruct().snapshotData;
            const upper = {
                ...lower,
                latestOutboundMessageBlockHeight:
                    BigInt(lower.latestOutboundMessageBlockHeight) + 1n
            };

            expect(
                await localDisputeExecutor.verifyOutboundMessageBlocks.staticCall(
                    [],
                    lower,
                    upper
                )
            ).to.equal(false);
        });
    });
});
