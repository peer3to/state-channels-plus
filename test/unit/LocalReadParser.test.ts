import {
    callAnswer,
    parseCall,
    parseEstimate,
    parseLocalRead,
    REVERT_ERROR_CODE
} from "@/evm/p2pRuntime/rpcNodes/lightClient/LocalReadParser";
import { NotLocalError } from "@/evm/p2pRuntime/rpcNodes/lightClient/NotLocalError";
import { peer3CallProof } from "@test/fixtures/lightClient/peer3CallProof";
import { peer3PartitionPushes } from "@test/fixtures/lightClient/peer3PartitionPushes";
import {
    lightClientAtPushedBlock,
    lightClientOverRecordedProof
} from "@test/fixtures/lightClient/PushedLightClientFixture";
import { expect } from "chai";
import { MaxUint256, toBeHex, toQuantity } from "ethers";

const CONTRACT = "0x5fbdb2315678afecb367f032d93f642f64180aa3";
const SENDER = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266";
const CALL_DATA = "0x06661abd";
const SLOT = "0x0";
/** The recorded node's contract and the account that called it, at its last pushed block. */
const { contract: PUSHED_CONTRACT, sender: PUSHED_SENDER } =
    peer3PartitionPushes;
const LAST_PUSHED = peer3PartitionPushes.blocks.length - 1;

describe("LocalReadParser", function () {
    it("answers a call at the latest block locally, with or without a sender, value and tag", function () {
        expect(parseCall([{ to: CONTRACT, data: CALL_DATA }])).to.deep.equal({
            from: undefined,
            to: CONTRACT,
            data: CALL_DATA,
            value: undefined
        });
        expect(
            parseCall([
                { from: SENDER, to: CONTRACT, data: CALL_DATA, value: "0x1f" },
                "latest"
            ])
        ).to.deep.equal({
            from: SENDER,
            to: CONTRACT,
            data: CALL_DATA,
            value: 31n
        });
        expect(
            parseCall([
                {
                    to: CONTRACT,
                    data: CALL_DATA,
                    type: "0x2",
                    chainId: "0x668ea"
                },
                "latest"
            ])
        ).to.deep.include({ to: CONTRACT, data: CALL_DATA });
        expect(parseCall([{ to: CONTRACT }, "latest"])).to.deep.include({
            data: "0x"
        });
        expect(
            parseLocalRead({
                jsonrpc: "2.0",
                id: 1,
                method: "eth_call",
                params: [{ to: CONTRACT, data: CALL_DATA }, "latest"]
            })
        ).to.be.a("function");
    });

    it("takes the addresses of a call and of an access list in any case, a wrong checksum included, as a node does", function () {
        // the first half in upper case: a wrong checksum
        const anyCase = (address: string) =>
            `0x${address.slice(2, 22).toUpperCase()}${address.slice(22)}`;
        const parsed = parseEstimate([
            {
                from: anyCase(SENDER),
                to: anyCase(CONTRACT),
                data: CALL_DATA,
                accessList: [{ address: anyCase(CONTRACT), storageKeys: [] }]
            }
        ]);

        expect(parsed?.estimate).to.deep.include({
            from: SENDER,
            to: CONTRACT,
            accessList: [{ address: CONTRACT, storageKeys: [] }]
        });
    });

    it("answers a call that carries its data as input locally", async function () {
        expect(
            parseCall([{ to: CONTRACT, input: CALL_DATA }, "latest"])
        ).to.deep.include({ data: CALL_DATA });
        const { sender, identity, input, ethCall } = peer3CallProof;
        const { value, block } = await parseLocalRead({
            jsonrpc: "2.0",
            id: 1,
            method: "eth_call",
            params: [{ from: sender, to: identity, input }, "latest"]
        })!(await lightClientOverRecordedProof());
        // the node's own answer, which echoes the input
        expect(value).to.deep.equal({ result: ethCall });
        expect(block.number).to.equal(peer3CallProof.number);
    });

    it("runs a call as the sender it names", async function () {
        const { sender, callerContract, callerAnswer } = peer3CallProof;
        const { value } = await parseLocalRead({
            jsonrpc: "2.0",
            id: 1,
            method: "eth_call",
            params: [{ from: sender, to: callerContract }, "latest"]
        })!(await lightClientOverRecordedProof());
        // the node's own answer: the caller and the origin are the sender
        expect(value).to.deep.equal({ result: callerAnswer });
    });

    it("answers a returned call with its data, and a reverted one with the node's revert error and data", function () {
        expect(callAnswer({ kind: "return", data: "0x2a" })).to.deep.equal({
            result: "0x2a"
        });
        expect(
            callAnswer({ kind: "revert", data: "0x08c379a0" })
        ).to.deep.equal({
            error: {
                code: REVERT_ERROR_CODE,
                message: "execution reverted",
                data: "0x08c379a0"
            }
        });
    });

    it("answers a call that failed locally without reverting with the node's error for it, and leaves one the node has no name for here to the node", function () {
        const error = (name: string) => ({
            error: {
                code: -32603,
                message: `evm error: ${name}`,
                data: "0x"
            }
        });

        expect(
            callAnswer({ kind: "failure", message: "out of gas" })
        ).to.deep.equal({
            error: { code: -32603, message: "out of gas" }
        });
        expect(
            callAnswer({
                kind: "failure",
                message: "invalid opcode",
                opcode: 254
            })
        ).to.deep.equal(error("InvalidCode(Opcode(254))"));
        // an undefined opcode, and one only the chain's newer hardfork defines (CLZ)
        expect(() =>
            callAnswer({
                kind: "failure",
                message: "invalid opcode",
                opcode: 0x0c
            })
        )
            .to.throw(NotLocalError, /invalid opcode/)
            .with.property("reason", "unnamedFailure");
        expect(() =>
            callAnswer({
                kind: "failure",
                message: "invalid opcode",
                opcode: 0x1e
            })
        )
            .to.throw(NotLocalError, /invalid opcode/)
            .with.property("reason", "unnamedFailure");
        expect(
            callAnswer({ kind: "failure", message: "stack underflow" })
        ).to.deep.equal(error("StackUnderflow"));
        expect(
            callAnswer({ kind: "failure", message: "insufficient balance" })
        ).to.deep.equal(error("OutOfFund"));
        expect(() =>
            callAnswer({ kind: "failure", message: "static state change" })
        )
            .to.throw(NotLocalError, /static state change/)
            .with.property("reason", "unnamedFailure");
    });

    it("answers storage, balance, code and transaction count at the latest block locally", async function () {
        const { lightClient, oracle } =
            await lightClientAtPushedBlock(LAST_PUSHED);
        const answer = async (method: string, params: unknown[]) => {
            const read = parseLocalRead({
                jsonrpc: "2.0",
                id: 1,
                method,
                params
            });
            const { value, block } = await read!(lightClient);
            expect(block.number, method).to.equal(oracle.number);
            return value;
        };
        // the node's own values at that block
        expect(
            await answer("eth_getStorageAt", [
                PUSHED_CONTRACT,
                toBeHex(20),
                "latest"
            ])
        ).to.deep.equal({ result: oracle.storage["20"] });
        expect(
            await answer("eth_getStorageAt", [PUSHED_CONTRACT, toBeHex(5, 32)])
        ).to.deep.equal({ result: oracle.storage["5"] });
        expect(
            await answer("eth_getBalance", [PUSHED_SENDER, "latest"])
        ).to.deep.equal({ result: toQuantity(BigInt(oracle.senderBalance)) });
        expect(
            await answer("eth_getTransactionCount", [PUSHED_SENDER, "latest"])
        ).to.deep.equal({ result: toQuantity(oracle.senderNonce) });
        expect(await answer("eth_getCode", [PUSHED_CONTRACT])).to.deep.equal({
            result: oracle.code
        });
    });

    it("answers the latest block's header locally, and leaves another block, or one with its transactions, to the node", async function () {
        const { lightClient, oracle } =
            await lightClientAtPushedBlock(LAST_PUSHED);
        const read = (params: unknown[]) =>
            parseLocalRead({
                jsonrpc: "2.0",
                id: 1,
                method: "eth_getBlockByNumber",
                params
            });

        const { value } = await read(["latest", false])!(lightClient);

        expect(value)
            .to.have.nested.property("result.number")
            .that.equals(toQuantity(oracle.number));
        for (const params of [
            ["latest", true],
            ["latest", "true"],
            ["latest"],
            ["latest", false, false],
            ["pending", false],
            [toQuantity(oracle.number), false]
        ])
            expect(read(params), String(params)).to.equal(undefined);
    });

    it("answers the latest block's number locally", async function () {
        const { lightClient, oracle } =
            await lightClientAtPushedBlock(LAST_PUSHED);

        const { value } = await parseLocalRead({
            jsonrpc: "2.0",
            id: 1,
            method: "eth_blockNumber",
            params: []
        })!(lightClient);

        expect(value).to.deep.equal({ result: toQuantity(oracle.number) });
    });

    it("leaves every pending read to the node", function () {
        const reads = [
            {
                method: "eth_call",
                params: [{ to: CONTRACT, data: CALL_DATA }, "pending"]
            },
            { method: "eth_getStorageAt", params: [CONTRACT, SLOT, "pending"] },
            { method: "eth_getBalance", params: [SENDER, "pending"] },
            { method: "eth_getCode", params: [CONTRACT, "pending"] },
            { method: "eth_getTransactionCount", params: [SENDER, "pending"] }
        ];
        for (const { method, params } of reads)
            expect(
                parseLocalRead({ jsonrpc: "2.0", id: 1, method, params }),
                method
            ).to.equal(undefined);
    });

    it("leaves a read at any block other than the latest to the node", function () {
        const tags = [
            "earliest",
            "safe",
            "finalized",
            { blockNumber: "0x10" },
            { blockHash: `0x${"ab".repeat(32)}` }
        ];
        for (const tag of tags) {
            expect(
                parseLocalRead({
                    jsonrpc: "2.0",
                    id: 1,
                    method: "eth_call",
                    params: [{ to: CONTRACT, data: CALL_DATA }, tag]
                }),
                `call at ${JSON.stringify(tag)}`
            ).to.equal(undefined);
            expect(
                parseLocalRead({
                    jsonrpc: "2.0",
                    id: 1,
                    method: "eth_getStorageAt",
                    params: [CONTRACT, SLOT, tag]
                }),
                `storage at ${JSON.stringify(tag)}`
            ).to.equal(undefined);
            expect(
                parseLocalRead({
                    jsonrpc: "2.0",
                    id: 1,
                    method: "eth_getBalance",
                    params: [SENDER, tag]
                }),
                `balance at ${JSON.stringify(tag)}`
            ).to.equal(undefined);
        }
    });

    it("answers a read at a block named by a hex quantity locally, and leaves a malformed or unsafe number to the node", async function () {
        const { lightClient, oracle } =
            await lightClientAtPushedBlock(LAST_PUSHED);
        const tag = toQuantity(oracle.number);
        const run = async (method: string, params: unknown[]) =>
            await parseLocalRead({ jsonrpc: "2.0", id: 1, method, params })!(
                lightClient
            );
        // the block the light client proves at answers
        expect(
            (await run("eth_getStorageAt", [PUSHED_CONTRACT, toBeHex(20), tag]))
                .value
        ).to.deep.equal({ result: oracle.storage["20"] });
        expect(
            (await run("eth_getBalance", [PUSHED_SENDER, tag])).value
        ).to.deep.equal({ result: toQuantity(BigInt(oracle.senderBalance)) });
        expect(
            (await run("eth_getCode", [PUSHED_CONTRACT, tag])).value
        ).to.deep.equal({ result: oracle.code });
        expect(
            (await run("eth_getTransactionCount", [PUSHED_SENDER, tag])).value
        ).to.deep.equal({ result: toQuantity(oracle.senderNonce) });
        const { sender, identity, data, ethCallData } = peer3CallProof;
        const recorded = await lightClientOverRecordedProof();
        const call = (blockTag: string) =>
            parseLocalRead({
                jsonrpc: "2.0",
                id: 1,
                method: "eth_call",
                params: [{ from: sender, to: identity, data }, blockTag]
            })!(recorded);
        expect(
            (await call(toQuantity(peer3CallProof.number))).value
        ).to.deep.equal({ result: ethCallData });
        let failure: unknown;
        try {
            await call(toQuantity(peer3CallProof.number + 1));
        } catch (error) {
            failure = error;
        }
        expect(failure, "a call at another block").to.be.instanceOf(
            NotLocalError
        );
        // a block other than the proven one goes to the node
        for (const other of [oracle.number - 1, oracle.number + 1])
            for (const method of [
                {
                    name: "eth_getStorageAt",
                    params: [PUSHED_CONTRACT, toBeHex(20)]
                },
                { name: "eth_getBalance", params: [PUSHED_SENDER] },
                { name: "eth_getCode", params: [PUSHED_CONTRACT] },
                { name: "eth_getTransactionCount", params: [PUSHED_SENDER] },
                {
                    name: "eth_call",
                    params: [
                        { from: PUSHED_SENDER, to: PUSHED_CONTRACT, data: "0x" }
                    ]
                }
            ]) {
                let failure: unknown;
                try {
                    await run(method.name, [
                        ...method.params,
                        toQuantity(other)
                    ]);
                } catch (error) {
                    failure = error;
                }
                expect(
                    failure,
                    `${method.name} at block ${other}`
                ).to.be.instanceOf(NotLocalError);
            }
        const unanswered = [
            "0x",
            "0x010",
            "16",
            16,
            "0xzz",
            `0x${"f".repeat(16)}`
        ];
        for (const tag of unanswered)
            expect(
                parseLocalRead({
                    jsonrpc: "2.0",
                    id: 1,
                    method: "eth_getBalance",
                    params: [SENDER, tag]
                }),
                `balance at ${JSON.stringify(tag)}`
            ).to.equal(undefined);
    });

    it("answers a call with a gas limit locally, and leaves one whose limit is no 256-bit quantity to the node", function () {
        const call = (gas: unknown) =>
            parseLocalRead({
                jsonrpc: "2.0",
                id: 1,
                method: "eth_call",
                params: [{ to: CONTRACT, data: CALL_DATA, gas }, "latest"]
            });

        expect(call("0x5208")).to.be.a("function");
        expect(call(toQuantity(MaxUint256))).to.be.a("function");
        expect(call(toQuantity(MaxUint256 + 1n))).to.equal(undefined);
        expect(call("5208")).to.equal(undefined);
        expect(call(21_000)).to.equal(undefined);
    });

    it("answers a call with fee fields at zero locally, and leaves one with a fee above zero to the node", function () {
        const answered = [
            { gasPrice: "0x0" },
            { maxFeePerGas: "0x0", maxPriorityFeePerGas: "0x0" }
        ];
        const refused = [
            { gasPrice: "0x1" },
            { maxFeePerGas: "0x1" },
            { maxPriorityFeePerGas: "0x1" }
        ];
        const call = (fee: object) =>
            parseLocalRead({
                jsonrpc: "2.0",
                id: 1,
                method: "eth_call",
                params: [{ to: CONTRACT, data: CALL_DATA, ...fee }, "latest"]
            });

        for (const fee of answered)
            expect(call(fee), JSON.stringify(fee)).to.be.a("function");
        for (const fee of refused)
            expect(call(fee), JSON.stringify(fee)).to.equal(undefined);
    });

    it("leaves a call with a field the local run does not honour to the node", function () {
        const fields = [
            { nonce: "0x0" },
            { accessList: [] },
            { blobVersionedHashes: [] },
            { authorizationList: [] }
        ];
        for (const field of fields)
            expect(
                parseLocalRead({
                    jsonrpc: "2.0",
                    id: 1,
                    method: "eth_call",
                    params: [
                        { to: CONTRACT, data: CALL_DATA, ...field },
                        "latest"
                    ]
                }),
                JSON.stringify(field)
            ).to.equal(undefined);
    });

    it("leaves a call with state overrides to the node", function () {
        expect(
            parseLocalRead({
                jsonrpc: "2.0",
                id: 1,
                method: "eth_call",
                params: [
                    { to: CONTRACT, data: CALL_DATA },
                    "latest",
                    { [CONTRACT]: { balance: "0x1" } }
                ]
            })
        ).to.equal(undefined);
    });

    it("leaves a creation, a call without a target, to the node", function () {
        expect(
            parseLocalRead({
                jsonrpc: "2.0",
                id: 1,
                method: "eth_call",
                params: [{ from: SENDER, data: CALL_DATA }, "latest"]
            })
        ).to.equal(undefined);
    });

    it("leaves a call with a malformed field to the node", function () {
        const calls = [
            { to: CONTRACT.slice(0, 40), data: CALL_DATA },
            { to: `0x${"zz".repeat(20)}`, data: CALL_DATA },
            { to: CONTRACT, from: "0x1234", data: CALL_DATA },
            { to: CONTRACT, data: "0x123" },
            { to: CONTRACT, data: "06661abd" },
            { to: CONTRACT, data: 7 },
            { to: CONTRACT, data: CALL_DATA, value: "0x01" },
            { to: CONTRACT, data: CALL_DATA, value: "1" },
            null,
            "0x"
        ];
        for (const call of calls)
            expect(
                parseLocalRead({
                    jsonrpc: "2.0",
                    id: 1,
                    method: "eth_call",
                    params: [call, "latest"]
                }),
                JSON.stringify(call)
            ).to.equal(undefined);
    });

    it("answers a call and an estimate that send the largest 256-bit value locally, and leaves a larger value to the node", function () {
        const params = (value: bigint) => [
            { to: CONTRACT, data: CALL_DATA, value: toQuantity(value) }
        ];

        expect(parseCall(params(MaxUint256))?.value).to.equal(MaxUint256);
        expect(parseEstimate(params(MaxUint256))?.estimate.value).to.equal(
            MaxUint256
        );
        expect(parseCall(params(MaxUint256 + 1n))).to.equal(undefined);
        expect(parseEstimate(params(MaxUint256 + 1n))).to.equal(undefined);
    });

    it("leaves an account or storage read with a malformed parameter to the node", function () {
        const reads = [
            {
                method: "eth_getStorageAt",
                params: [CONTRACT, `0x${"1".repeat(65)}`, "latest"]
            },
            { method: "eth_getStorageAt", params: [CONTRACT, "0x", "latest"] },
            { method: "eth_getStorageAt", params: [CONTRACT, 0, "latest"] },
            { method: "eth_getStorageAt", params: ["0x1234", SLOT, "latest"] },
            { method: "eth_getBalance", params: ["0x1234", "latest"] },
            { method: "eth_getCode", params: [42, "latest"] },
            {
                method: "eth_getTransactionCount",
                params: [`0x${"zz".repeat(20)}`, "latest"]
            }
        ];
        for (const { method, params } of reads)
            expect(
                parseLocalRead({ jsonrpc: "2.0", id: 1, method, params }),
                `${method} ${JSON.stringify(params)}`
            ).to.equal(undefined);
    });

    it("leaves a read with more parameters than its method takes to the node", function () {
        const reads = [
            {
                method: "eth_getStorageAt",
                params: [CONTRACT, SLOT, "latest", "latest"]
            },
            { method: "eth_getBalance", params: [SENDER, "latest", "latest"] },
            { method: "eth_getCode", params: [CONTRACT, "latest", "latest"] },
            {
                method: "eth_getTransactionCount",
                params: [SENDER, "latest", "latest"]
            }
        ];
        for (const { method, params } of reads)
            expect(
                parseLocalRead({ jsonrpc: "2.0", id: 1, method, params }),
                method
            ).to.equal(undefined);
    });

    it("leaves every other method to the node", function () {
        const requests = [
            { method: "eth_getLogs", params: [{ address: CONTRACT }] },
            {
                method: "eth_estimateGas",
                params: [{ to: CONTRACT, data: CALL_DATA }]
            },
            { method: "eth_getProof", params: [CONTRACT, [SLOT], "latest"] },
            { method: "chain_getHeader", params: [] }
        ];
        for (const { method, params } of requests)
            expect(
                parseLocalRead({ jsonrpc: "2.0", id: 1, method, params }),
                method
            ).to.equal(undefined);
    });
});
