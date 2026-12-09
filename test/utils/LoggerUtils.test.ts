import { BlockValidationResult, Status } from "@/types/flags";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { LogStore } from "@/utils/logging/logStore";
import { NodeLogger } from "@/utils/logging/node/NodeLogger";
import * as factory from "@test/factory";
import {
    LocalDisputeExecutor__factory,
    UtilityFacet__factory
} from "@typechain-types";
import { expect } from "chai";
import { ethers } from "ethers";

describe("LoggerUtils", function () {
    it("names an RPC node by scheme and host, without credentials, path or query", function () {
        expect(
            LoggerUtils.getRpcNodeMetadata(
                "wss://user:secret@rpc.example:443/v2/secret?key=secret"
            )
        ).to.deep.equal({ rpcNode: "wss://rpc.example" });
        expect(
            LoggerUtils.getRpcNodeMetadata(
                "ws://127.0.0.1:8546/v2/secret?key=1"
            )
        ).to.deep.equal({ rpcNode: "ws://127.0.0.1:8546" });
    });

    it("names an unparseable RPC node URL without repeating it", function () {
        expect(
            LoggerUtils.getRpcNodeMetadata("not a url secret")
        ).to.deep.equal({ rpcNode: "unparseable URL" });
    });

    it("names every RPC node of a list by scheme and host", function () {
        expect(
            LoggerUtils.getRpcNodesMetadata([
                "wss://user:secret@primary.example/v2?key=secret",
                "not a url"
            ])
        ).to.deep.equal({
            rpcNodes: ["wss://primary.example", "unparseable URL"]
        });
    });

    it("marks block confirmation bytes that do not decode instead of throwing", function () {
        const blockConfirmation = factory.blockConfirmation({
            signedBlock: {
                encodedBlock: factory.hash(),
                signature: factory.signature()
            }
        });

        const metadata =
            LoggerUtils.getBlockConfirmationStructMetadata(blockConfirmation);

        expect(metadata).to.include({
            undecodableBlock: true,
            originalSignature: String(blockConfirmation.signedBlock.signature)
        });
        expect(metadata).to.not.have.property("blockHeight");
    });

    it("names each state-proof block of a dispute by its bytes' hash and length, an undecodable one included", function () {
        const decodable = factory.blockConfirmation();
        const undecodable = factory.blockConfirmation({
            signedBlock: {
                encodedBlock: "0xdeadbeef",
                signature: factory.signature()
            },
            signatures: [factory.signature()]
        });
        const dispute = factory.dispute({
            input: {
                stateProof: {
                    milestones: [
                        { blockConfirmations: [decodable, undecodable] },
                        { blockConfirmations: [] }
                    ]
                }
            }
        });

        const { stateProof } = LoggerUtils.getDisputeMetadata(dispute).input;

        expect(stateProof).to.deep.equal({
            milestonesCount: 2,
            milestones: [
                {
                    milestoneIndex: 0,
                    confirmationsCount: 2,
                    confirmations: [
                        {
                            blockHash: ethers.keccak256(
                                decodable.signedBlock.encodedBlock
                            ),
                            encodedBlockByteLength: ethers.dataLength(
                                decodable.signedBlock.encodedBlock
                            ),
                            signaturesCount: 2
                        },
                        {
                            blockHash: ethers.keccak256("0xdeadbeef"),
                            encodedBlockByteLength: 4,
                            signaturesCount: 1
                        }
                    ]
                },
                { milestoneIndex: 1, confirmationsCount: 0, confirmations: [] }
            ]
        });
    });

    it("carries the dispute hash only when the caller passes it", function () {
        const dispute = factory.dispute();
        const disputeHash = factory.hash();

        expect(LoggerUtils.getDisputeMetadata(dispute).disputeHash).to.equal(
            undefined
        );
        expect(
            LoggerUtils.getDisputeMetadata(dispute, disputeHash).disputeHash
        ).to.equal(disputeHash);
        expect(
            LoggerUtils.getDisputeFraudProofMeta(
                factory.disputeFraudProof(dispute)
            ).dispute.disputeHash
        ).to.equal(undefined);
    });

    it("formats known and unknown numeric enum members without changing strings", function () {
        expect(LoggerUtils.enumToString(Status, Status.SYNCED)).to.equal(
            "SYNCED"
        );
        expect(LoggerUtils.enumToString(Status, -1)).to.equal("UNKNOWN(-1)");
        expect(
            LoggerUtils.enumToString<Record<string, string | number>>(
                Status,
                "custom"
            )
        ).to.equal("custom");
    });

    it("logs objective time failure using captured time and previous timestamps", function () {
        const block = factory.block();
        const store = new LogStore(1024 * 1024, true);
        const logger = new NodeLogger(
            {},
            {},
            "verbose",
            store,
            { attachErrorListener: false },
            new Set(),
            true
        );
        try {
            LoggerUtils.logTimeValidationFailed(logger, {
                block,
                nowSeconds: block.timestamp + 10,
                checkType: "objective",
                validationResult: BlockValidationResult.DISPUTE,
                allowedSkewSeconds: 3,
                violatedRule: "previous timestamp",
                previousTimestamp: 1,
                previousOriginalTimestamp: 0
            });
            const entry = store.getAllLogs()[0];
            expect(entry.level).to.equal("warn");
            expect(entry.message).to.equal(
                "Time validation failed - block timestamp outside allowed window"
            );
            expect(entry.meta[0]).to.deep.equal({
                checkType: "objective",
                violatedRule: "previous timestamp",
                validationResult: "DISPUTE",
                blockHeight: block.height,
                nowSeconds: block.timestamp + 10,
                blockTimestamp: block.timestamp,
                differenceSeconds: 10,
                allowedSkewSeconds: 3,
                excessSeconds: 7,
                previousTimestamp: 1,
                previousOriginalTimestamp: 0
            });
        } finally {
            logger.dispose();
        }
    });

    it("omits previous timestamp fields for subjective time failures", function () {
        const block = factory.block();
        const store = new LogStore(1024 * 1024, true);
        const logger = new NodeLogger(
            {},
            {},
            "verbose",
            store,
            { attachErrorListener: false },
            new Set(),
            true
        );
        try {
            LoggerUtils.logTimeValidationFailed(logger, {
                block,
                nowSeconds: block.timestamp - 2,
                checkType: "subjective",
                validationResult: BlockValidationResult.NOT_ENOUGH_TIME,
                allowedSkewSeconds: 3,
                violatedRule: "arrival",
                previousTimestamp: 1
            });
            const metadata = store.getAllLogs()[0].meta[0];
            expect(metadata.differenceSeconds).to.equal(2);
            expect(metadata.excessSeconds).to.equal(0);
            expect(metadata).not.to.have.property("previousTimestamp");
            expect(metadata).not.to.have.property("previousOriginalTimestamp");
        } finally {
            logger.dispose();
        }
    });

    it("builds contract-call metadata from encoded calldata", function () {
        const contractInterface = new ethers.Interface([
            "function setValue(uint256 value)"
        ]);
        const encodedData = contractInterface.encodeFunctionData("setValue", [
            42n
        ]);
        const contractAddress = ethers.Wallet.createRandom().address;

        expect(
            LoggerUtils.getContractCallMetadata(encodedData, contractAddress)
        ).to.deep.equal({
            contractAddress,
            functionSelector: encodedData.slice(0, 10),
            // no SDK contract declares setValue(uint256)
            functionName: encodedData.slice(0, 10),
            calldataBytes: ethers.dataLength(encodedData)
        });
    });

    it("names any calldata a peer can author without throwing", function () {
        // peer-authored calldata reaches this on every block validation
        const shorterThanASelector = ["0x", "0x12"];
        const unknownSelector = ethers
            .id("neverOnAnySdkContract()")
            .slice(0, 10);

        for (const data of [...shorterThanASelector, unknownSelector]) {
            expect(
                LoggerUtils.getContractCallMetadata(data).functionName
            ).to.equal(data);
        }
    });

    it("names a selector the SDK contract surface declares", function () {
        // selector of the manager's postBlockCalldata(SignedBlock,uint256)
        const functionSelector = ethers
            .id("postBlockCalldata((bytes,bytes),uint256)")
            .slice(0, 10);

        expect(
            LoggerUtils.getContractCallMetadata(functionSelector).functionName
        ).to.equal("postBlockCalldata");
    });

    it("names a function only the local dispute executor declares", function () {
        const functionSelector =
            LocalDisputeExecutor__factory.createInterface().getFunction(
                "computeDisputeOutputState"
            )!.selector;

        expect(
            LoggerUtils.getContractCallMetadata(functionSelector).functionName
        ).to.equal("computeDisputeOutputState");
    });

    it("names a pure check only the local UtilityFacet declares", function () {
        const functionSelector =
            UtilityFacet__factory.createInterface().getFunction(
                "hasDisputeReason"
            )!.selector;

        expect(
            LoggerUtils.getContractCallMetadata(functionSelector).functionName
        ).to.equal("hasDisputeReason");
    });

    describe("getCustomEvmErrorMetadata", function () {
        it("names every revert arg from the error ABI", function () {
            const expectedParticipant = factory.randomAddress();
            const actualSubmitter = factory.randomAddress();

            const metadata = LoggerUtils.getCustomEvmErrorMetadata(
                factory.customEvmError("ErrorJoinChannelInvalidSubmitter", [
                    expectedParticipant,
                    actualSubmitter
                ])
            );

            // nothing here lists those field names - they come off the decoded
            // result, so any custom error describes itself in the log
            expect(metadata).to.deep.equal({
                errorName: "ErrorJoinChannelInvalidSubmitter",
                args: { expectedParticipant, actualSubmitter }
            });
        });

        it("keeps numeric revert args as bigints", function () {
            const submittedSnapshotInboundHash = factory.hash();
            const expectedTargetInboundHash = factory.hash();
            const runningInboundHash = factory.hash();

            const metadata = LoggerUtils.getCustomEvmErrorMetadata(
                factory.customEvmError(
                    "ErrorDisputeInboundMessageBlocksInvalid",
                    [
                        submittedSnapshotInboundHash,
                        expectedTargetInboundHash,
                        runningInboundHash,
                        1,
                        3,
                        2
                    ]
                )
            );

            // the log pipeline stringifies bigints on its way out, so they must
            // arrive here intact rather than narrowed to a lossy number
            expect(metadata?.args).to.deep.equal({
                submittedSnapshotInboundHash,
                expectedTargetInboundHash,
                runningInboundHash,
                breakIndex: 1n,
                submittedBlockCount: 3n,
                failureReason: 2n
            });
        });

        it("an error without args still reports its name", function () {
            expect(
                LoggerUtils.getCustomEvmErrorMetadata(
                    factory.customEvmError("ErrorNoDisputesProvided")
                )
            ).to.deep.equal({
                errorName: "ErrorNoDisputesProvided",
                args: []
            });
        });

        it("no decoded custom error yields no metadata", function () {
            // tryDecodeCustomError returns null; an optional caller has undefined
            expect(LoggerUtils.getCustomEvmErrorMetadata(null)).to.equal(
                undefined
            );
            expect(LoggerUtils.getCustomEvmErrorMetadata(undefined)).to.equal(
                undefined
            );
        });
    });

    it("reports each message block's previousBlockHash", function () {
        const blocks = factory.linkedMessageBlocks(3);

        const metadata = blocks.map((messageBlock) =>
            LoggerUtils.getMessageBlockMetadata(messageBlock)
        );

        // the linkage `_verifyInboundMessageBlocks` walks; without it a log of
        // a failed inbound check cannot say where the chain broke
        expect(metadata.map((entry) => entry.previousBlockHash)).to.deep.equal(
            blocks.map((messageBlock) => String(messageBlock.previousBlockHash))
        );
    });

    it("pairs the submitted snapshot head with the computed reduction target", function () {
        const submittedSnapshotInboundHash = factory.hash();
        const computedTargetInboundHash = factory.hash();
        const inboundMessageBlocks = factory.linkedMessageBlocks(
            2,
            submittedSnapshotInboundHash
        );
        const reduceData = factory.reduceData({
            latestStateSnapshot: {
                snapshotData: factory.snapshotData({
                    latestInboundMessageBlockHash: submittedSnapshotInboundHash
                }),
                forkId: factory.zeroHex(),
                blockHeight: 0n,
                timestamp: 0n
            },
            reducedOutput: factory.reduceOutput({
                latestInboundMessageBlockHash: computedTargetInboundHash
            }),
            inboundMessageBlocks
        });

        const metadata = LoggerUtils.getReductionInboundMetadata(reduceData);

        expect(metadata.submittedSnapshotInboundHash).to.equal(
            submittedSnapshotInboundHash
        );
        expect(metadata.computedTargetInboundHash).to.equal(
            computedTargetInboundHash
        );
        expect(metadata.submittedInboundBlocks).to.deep.equal(
            inboundMessageBlocks.map((messageBlock) =>
                LoggerUtils.getMessageBlockMetadata(messageBlock)
            )
        );
    });
});
