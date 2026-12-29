import OversizedFacetUnionArtifact from "../../artifacts/contracts/test/OversizedFacetUnion.sol/OversizedFacetUnion.json";
import MathConsumerFacetArtifact from "../../artifacts/contracts/V1/examples/MathStateMachine/MathConsumerFacet.sol/MathConsumerFacet.json";
import MathStateMachineArtifact from "../../artifacts/contracts/V1/examples/MathStateMachine/MathStateMachine.sol/MathStateMachine.json";
import { DEFAULT_MAX_CHANNEL_PARTICIPANTS } from "../../scripts/V1/deploy";
import {
    deploy,
    deployArtifact,
    deployFacets,
    deployFullStack,
    deployLocalDisputeExecutor
} from "../../scripts/V1/deploy";
import { deployArtifactLocal } from "../../scripts/V1/deployLocal";
import LocalContractExecutorSigner from "@/evm/signer/LocalContractExecutorSigner";
import { ContractSizeLimitError, EIP170_RUNTIME_LIMIT_BYTES } from "@/index";
import { Codec, SignatureUtils, Type } from "@/utils";
import { bytecodeLength } from "@/utils/contractSize";
import { routedFacetArtifacts } from "@/utils/routedFacets";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import * as factory from "@test/factory";
import { withPlainWallet } from "@test/fixtures/node/PlainWalletDeployFixture";
import {
    createSdkOwnedExecutor,
    disposeSdkExecutorFixtures
} from "@test/fixtures/node/SdkExecutorFixture";
import {
    createJoinChannelTestObject,
    createOpenChannelTestObject
} from "@test/test_utils/testHelpers";
import { LocalDisputeExecutor__factory } from "@typechain-types";
import { OpenChannelConfirmationStruct } from "@typechain-types/contracts/V1/StateChannelManagerInterface";
import { expect } from "chai";
import { Contract, ContractFactory, type Signer, ZeroHash } from "ethers";
import { ethers } from "hardhat";

describe("Universal Deployment", () => {
    after(disposeSdkExecutorFixtures);
    let deployer: HardhatEthersSigner;
    let localSigner: LocalContractExecutorSigner;

    const deployMathStateMachineLocally = async (signer: Signer) => {
        const factory = new ContractFactory(
            MathStateMachineArtifact.abi,
            MathStateMachineArtifact.bytecode,
            signer
        );
        const response = await signer.sendTransaction(
            await factory.getDeployTransaction(
                5000000,
                DEFAULT_MAX_CHANNEL_PARTICIPANTS
            )
        );
        const receipt = await response.wait();
        if (!receipt?.contractAddress) {
            throw new Error(
                "No local MathStateMachine contract address created"
            );
        }
        return receipt.contractAddress;
    };

    before(async () => {
        [deployer] = await ethers.getSigners();
        localSigner = new LocalContractExecutorSigner(
            deployer,
            await createSdkOwnedExecutor({ dedicatedThread: false })
        );
    });

    describe("Local Diamond", () => {
        it("deploys a local state machine directly with the signer", async () => {
            const deployedAddress =
                await deployMathStateMachineLocally(localSigner);

            expect(deployedAddress.toString()).to.not.equal(ethers.ZeroAddress);
            expect(deployedAddress.toString()).to.match(/^0x[a-fA-F0-9]{40}$/);
        });

        it("rejects a real oversized artifact before submitting a production deployment", async () => {
            const nonceBefore = await deployer.getNonce();
            let failure: unknown;
            try {
                await deployArtifact(OversizedFacetUnionArtifact, deployer);
            } catch (error) {
                failure = error;
            }

            expect(failure).to.be.instanceOf(ContractSizeLimitError);
            const sizeError = failure as ContractSizeLimitError;
            expect(sizeError.contractName).to.equal("OversizedFacetUnion");
            expect(sizeError.measuredBytes).to.be.greaterThan(
                sizeError.limitBytes
            );
            expect(sizeError.limitBytes).to.equal(24_576);
            expect(sizeError.excessBytes).to.equal(
                sizeError.measuredBytes - sizeError.limitBytes
            );
            expect(await deployer.getNonce()).to.equal(nonceBefore);
        });

        it("deploys LocalDisputeExecutor and an oversized artifact through the exempt local path", async () => {
            // premise: the production path rejects this artifact's runtime
            expect(
                bytecodeLength(OversizedFacetUnionArtifact.deployedBytecode)
            ).to.be.greaterThan(EIP170_RUNTIME_LIMIT_BYTES);
            // the local path runs no size preflight, so it deploys here
            const oversizedAddress = await deployArtifactLocal(
                OversizedFacetUnionArtifact,
                localSigner
            );
            // a call decodes only if the code is there: an address with no
            // code answers 0x, which ethers cannot decode
            const oversized = new Contract(
                oversizedAddress,
                OversizedFacetUnionArtifact.abi,
                localSigner
            );
            const answer = await oversized.getAnchorSnapshot(
                ZeroHash,
                ZeroHash
            );
            expect(answer).to.have.length(2);

            const { address: executorAddress, utilityFacetAddress } =
                await deployLocalDisputeExecutor(
                    deployMathStateMachineLocally,
                    localSigner,
                    12_000_000
                );

            expect(executorAddress).to.not.equal(ethers.ZeroAddress);
            expect(executorAddress).to.match(/^0x[a-fA-F0-9]{40}$/);
            expect(utilityFacetAddress).to.match(/^0x[a-fA-F0-9]{40}$/);
            const executor = LocalDisputeExecutor__factory.connect(
                executorAddress.toString(),
                localSigner
            );
            // an empty run between equal snapshots is valid: the call reaches
            // the executor's utility facet and answers
            const { snapshotData } = factory.stateSnapshot().toStruct();
            expect(
                await executor.verifyOutboundMessageBlocks.staticCall(
                    [],
                    snapshotData,
                    snapshotData
                )
            ).to.equal(true);
        });
    });

    describe("consumer facet Deployment", () => {
        let mathStateMachineAddress: string;
        let consumerFacetAddress: string;

        before(async () => {
            const { address: mathAddress } = await deployArtifact(
                MathStateMachineArtifact,
                deployer,
                {
                    args: [5000000, DEFAULT_MAX_CHANNEL_PARTICIPANTS]
                }
            );
            mathStateMachineAddress = mathAddress;

            const { address: consumerAddress } = await deployArtifact(
                MathConsumerFacetArtifact,
                deployer
            );
            consumerFacetAddress = consumerAddress;
        });
        it("deploys with consumer facet", async () => {
            const { address: diamondAddress, contract: diamondContract } =
                await deploy(
                    mathStateMachineAddress,
                    consumerFacetAddress,
                    deployer
                );

            expect(diamondAddress).to.not.equal(ethers.ZeroAddress);

            const times = await diamondContract.getAllTimes();
            expect(times).to.deep.equal([15n, 5n, 30n, 30n]);
            expect(await diamondContract.getGasLimit()).to.equal(3_000_000n);
        });

        it("deploys with a custom dispute execution gas limit", async () => {
            const { contract: diamondContract } = await deploy(
                mathStateMachineAddress,
                consumerFacetAddress,
                deployer,
                undefined,
                12_000_000
            );

            expect(await diamondContract.getGasLimit()).to.equal(12_000_000n);
        });

        it("parses proxy and facet custom errors through the returned binding", async () => {
            const { contract: diamondContract } = await deploy(
                mathStateMachineAddress,
                consumerFacetAddress,
                deployer
            );

            const currentBlock = await ethers.provider.getBlock("latest");
            const [, agreementTime, chainFallbackTime] =
                await diamondContract.getAllTimes();
            const maxTimestamp = BigInt(currentBlock!.timestamp - 1);
            const signedBlock = factory.signedBlock({
                encodedBlock: factory
                    .block(
                        {
                            header: {
                                timestamp:
                                    maxTimestamp -
                                    agreementTime -
                                    chainFallbackTime
                            }
                        },
                        deployer
                    )
                    .encode()
            });
            let proxyFailure: any;
            try {
                await diamondContract.postBlockCalldata(signedBlock);
            } catch (error) {
                proxyFailure = error;
            }
            const proxyError = diamondContract.interface.parseError(
                proxyFailure.data
            );
            expect(proxyError?.name).to.equal(
                "RaceConditionBlockCalldataTimestampTooLate"
            );
            // the posting limit of the block ended one second before the
            // latest chain block, so the chain reverted with exactly that
            // comparison
            expect(proxyError?.args.maxTimestamp).to.equal(maxTimestamp);
            expect(Number(proxyError?.args.currentTimestamp)).to.be.greaterThan(
                Number(proxyError?.args.maxTimestamp)
            );

            const [, secondSigner] = await ethers.getSigners();
            const openChannel = await createOpenChannelTestObject(
                diamondContract,
                [deployer.address, secondSigner.address]
            );
            const firstSignature = await SignatureUtils.signOpenChannel(
                openChannel,
                deployer
            );
            const secondSignature = await SignatureUtils.signOpenChannel(
                openChannel,
                secondSigner
            );
            const invalidSignature = `${ethers.Signature.from(firstSignature.signature).serialized}00`;
            const validSignature = ethers.Signature.from(
                secondSignature.signature
            ).serialized;
            let facetFailure: any;
            try {
                await diamondContract.open({
                    encodedOpenChannel: firstSignature.encoded,
                    signatures: [invalidSignature, validSignature]
                });
            } catch (error) {
                facetFailure = error;
            }
            const facetError = diamondContract.interface.parseError(
                facetFailure.data
            );
            expect(facetError?.name).to.equal("ECDSAInvalidSignatureLength");
            expect(facetError?.args[0]).to.equal(66n);

            const invalidSubmitterJoin = createJoinChannelTestObject(
                secondSigner.address
            );
            let routedFacetFailure: any;
            try {
                await diamondContract.joinChannel(
                    {
                        signedJoinChannel: {
                            encodedJoinChannel: Codec.encode(
                                invalidSubmitterJoin,
                                Type.JoinChannel
                            ),
                            signature: "0x"
                        },
                        signatures: []
                    },
                    ethers.ZeroHash,
                    ethers.ZeroHash
                );
            } catch (error) {
                routedFacetFailure = error;
            }
            const routedFacetError = diamondContract.interface.parseError(
                routedFacetFailure.data
            );
            expect(routedFacetError?.name).to.equal(
                "ErrorJoinChannelInvalidSubmitter"
            );
            expect(routedFacetError?.args[0]).to.equal(secondSigner.address);
            expect(routedFacetError?.args[1]).to.equal(deployer.address);
        });

        it("fails with invalid consumer facet", async () => {
            const fakeConsumerFacetAddress =
                "0x1234567890123456789012345678901234567890";

            const { contract: diamondContract } = await deploy(
                mathStateMachineAddress,
                fakeConsumerFacetAddress,
                deployer
            );

            const openChannelData = ["0x"];
            const signatures = ["0x"];
            const openChannelConfirmation: OpenChannelConfirmationStruct = {
                encodedOpenChannel: ethers.toUtf8Bytes(
                    JSON.stringify(openChannelData)
                ),
                signatures: signatures
            };

            await expect(diamondContract.open(openChannelConfirmation)).to.be
                .reverted;
        });
    });

    // A plain wallet fills each nonce from the provider's cached pending read,
    // so back-to-back deploys reuse one nonce unless the entry counts them.
    describe("plain wallet deployment", () => {
        it("deploys the full stack from a plain wallet, one nonce per transaction, bound to the wallet", async () => {
            await withPlainWallet(async ({ wallet, minedNonce }) => {
                const before = await minedNonce();
                const { address, contract } = await deployFullStack(wallet, {
                    stateMachineArtifact: MathStateMachineArtifact,
                    consumerFacetArtifact: MathConsumerFacetArtifact,
                    stateMachineArgs: [
                        5_000_000,
                        DEFAULT_MAX_CHANNEL_PARTICIPANTS
                    ],
                    consumerFacetArgs: []
                });

                expect(await minedNonce()).to.equal(
                    before + 2 + routedFacetArtifacts.length + 1
                );
                expect(await wallet.provider!.getCode(address)).to.not.equal(
                    "0x"
                );
                expect(contract.runner).to.equal(wallet);
            });
        });

        it("deploys the facets and the proxy from a plain wallet, one nonce per transaction, bound to the wallet", async () => {
            await withPlainWallet(async ({ wallet, setup, minedNonce }) => {
                const { address: stateMachine } = await deployArtifact(
                    MathStateMachineArtifact,
                    setup,
                    { args: [5_000_000, DEFAULT_MAX_CHANNEL_PARTICIPANTS] }
                );
                const { address: consumerFacet } = await deployArtifact(
                    MathConsumerFacetArtifact,
                    setup
                );
                const before = await minedNonce();
                const { contract } = await deploy(
                    stateMachine,
                    consumerFacet,
                    wallet
                );

                expect(await minedNonce()).to.equal(
                    before + routedFacetArtifacts.length + 1
                );
                expect(contract.runner).to.equal(wallet);
            });
        });

        it("deploys every routed facet from a plain wallet", async () => {
            await withPlainWallet(async ({ wallet }) => {
                const facets = await deployFacets(wallet);

                expect(facets).to.have.length(routedFacetArtifacts.length);
                for (const facet of facets)
                    expect(await wallet.provider!.getCode(facet)).to.not.equal(
                        "0x"
                    );
            });
        });
    });
});
