// @distributed-requires: lightClient
import StorageProofError from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/StorageProofError";
import {
    contractStorageKey,
    systemAccountKey
} from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/substrate/frontierStateKeys";
import {
    LightClientNodeFixture,
    readerOver
} from "@test/fixtures/lightClient/LightClientNodeFixture";
import { rejectionOf } from "@test/utils/rejectionOf";
import { expect } from "chai";
import { toBeHex, ZeroHash } from "ethers";

const SLOT_ONE = toBeHex(1, 32);
const SLOT_TWO = toBeHex(2, 32);

describe("Light client proven reads", function () {
    let node: LightClientNodeFixture | undefined;

    afterEach(async function () {
        await node?.stop();
        node = undefined;
    });

    it("reads slots, code and accounts proven at the node's best block, equal to the node's own answers", async function () {
        node = await LightClientNodeFixture.start();
        const contract = await node.deployStoreAndLogContract();
        const value = toBeHex(0xaaaa, 32);
        await node.store(contract, SLOT_ONE, value);
        const socket = await node.connectToNode();
        const reader = readerOver(socket);

        const head = await node.servedHead();
        const [ofContract, ofSender] = await reader.read(head, [
            {
                address: contract,
                slots: [SLOT_TWO, SLOT_ONE],
                account: true,
                code: true
            },
            {
                address: node.senderAddress,
                slots: [],
                account: true,
                code: false
            }
        ]);

        expect(head.hash).to.equal(
            await socket.request("chain_getBlockHash", [head.number])
        );
        const block = await node.provider.getBlock(head.number);
        expect(head.ethereumBlockHash).to.equal(block?.hash);
        expect(ofContract.storage).to.deep.equal([ZeroHash, value]);
        expect(ofContract.storage[1]).to.equal(
            await node.provider.getStorage(contract, SLOT_ONE, head.number)
        );
        expect(ofContract.code).to.equal(
            await node.provider.getCode(contract, head.number)
        );
        expect(ofContract.code).to.not.equal("0x");
        expect(ofContract.account).to.deep.equal({
            nonce: 1n,
            balance: 0n
        });
        expect(ofSender).to.deep.equal({
            address: node.senderAddress,
            storage: [],
            account: {
                nonce: BigInt(
                    await node.provider.getTransactionCount(
                        node.senderAddress,
                        head.number
                    )
                ),
                balance: await node.provider.getBalance(
                    node.senderAddress,
                    head.number
                )
            }
        });
        expect(ofSender.account?.nonce).to.equal(2n);
        expect(ofSender.account?.balance).to.not.equal(0n);
    });

    it("reads a block's own state after the chain moved on", async function () {
        node = await LightClientNodeFixture.start();
        const contract = await node.deployStoreAndLogContract();
        const first = toBeHex(0xaaaa, 32);
        const second = toBeHex(0xbbbb, 32);
        await node.store(contract, SLOT_ONE, first);
        const reader = readerOver(await node.connectToNode());
        const read = [
            {
                address: contract,
                slots: [SLOT_ONE],
                account: false,
                code: false
            }
        ];

        const earlier = await node.servedHead();
        const receipt = await node.store(contract, SLOT_ONE, second);
        const later = await node.servedHead();

        expect(later.number).to.be.at.least(receipt.blockNumber);
        expect(later.number).to.be.greaterThan(earlier.number);
        expect(await reader.read(earlier, read)).to.deep.equal([
            { address: contract, storage: [first] }
        ]);
        expect(await reader.read(later, read)).to.deep.equal([
            { address: contract, storage: [second] }
        ]);
    });

    it("asks the node for no proof when a read asks nothing", async function () {
        node = await LightClientNodeFixture.start();
        await node.firstBlockSealed();
        const { proxy, socket } = await node.connectToNodeThroughProxy();
        const reader = readerOver(socket);
        const head = await node.servedHead();

        expect(
            await reader.read(head, [
                {
                    address: node.senderAddress,
                    slots: [],
                    account: false,
                    code: false
                }
            ])
        ).to.deep.equal([{ address: node.senderAddress, storage: [] }]);
        expect(await reader.read(head, [])).to.deep.equal([]);
        expect(proxy.forwardedCount("state_getReadProof")).to.equal(0);
    });

    it("throws when the node answers with the proof of another block", async function () {
        node = await LightClientNodeFixture.start();
        const contract = await node.deployStoreAndLogContract();
        const second = toBeHex(0xbbbb, 32);
        await node.store(contract, SLOT_ONE, toBeHex(0xaaaa, 32));
        const { proxy, socket } = await node.connectToNodeThroughProxy();
        const reader = readerOver(socket);
        const read = [
            {
                address: contract,
                slots: [SLOT_ONE],
                account: false,
                code: false
            }
        ];

        const earlier = await node.servedHead();
        await node.store(contract, SLOT_ONE, second);
        const later = await node.servedHead();
        const earlierProof = await socket.request("state_getReadProof", [
            [contractStorageKey(contract, SLOT_ONE)],
            earlier.hash
        ]);
        proxy.answerNextRequest("state_getReadProof", earlierProof);

        expect(await rejectionOf(reader.read(later, read)))
            .to.be.instanceOf(StorageProofError)
            .with.property("message")
            .that.includes("holds no node with hash");
        // the node's own proof of that block is accepted
        expect(await reader.read(later, read)).to.deep.equal([
            { address: contract, storage: [second] }
        ]);
    });

    it("throws when the node answers a read with no proof", async function () {
        node = await LightClientNodeFixture.start();
        await node.firstBlockSealed();
        const { proxy, socket } = await node.connectToNodeThroughProxy();
        const reader = readerOver(socket);
        const head = await node.servedHead();
        const read = [
            {
                address: node.senderAddress,
                slots: [],
                account: true,
                code: false
            }
        ];

        proxy.answerNextRequest("state_getReadProof", null);
        expect(await rejectionOf(reader.read(head, read)))
            .to.be.instanceOf(StorageProofError)
            .with.property("message")
            .that.includes("no read proof");
        proxy.answerNextRequest("state_getReadProof", {
            at: head.hash,
            proof: ["not hex"]
        });
        expect(await rejectionOf(reader.read(head, read)))
            .to.be.instanceOf(StorageProofError)
            .with.property("message")
            .that.includes("no read proof");
        // an empty proof is a proof that decides nothing
        proxy.answerNextRequest("state_getReadProof", {
            at: head.hash,
            proof: []
        });
        expect(await rejectionOf(reader.read(head, read)))
            .to.be.instanceOf(StorageProofError)
            .with.property("message")
            .that.includes("holds no node with hash");
    });

    it("throws when a proof node is hex that is not whole bytes", async function () {
        node = await LightClientNodeFixture.start();
        await node.firstBlockSealed();
        const { proxy, socket } = await node.connectToNodeThroughProxy();
        const reader = readerOver(socket);
        const head = await node.servedHead();
        const read = [
            {
                address: node.senderAddress,
                slots: [],
                account: true,
                code: false
            }
        ];

        proxy.answerNextRequest("state_getReadProof", {
            at: head.hash,
            proof: ["0x0"]
        });
        expect(await rejectionOf(reader.read(head, read)))
            .to.be.instanceOf(StorageProofError)
            .with.property("message")
            .that.includes("no read proof");
        // the node's own proof is accepted
        expect(await reader.read(head, read)).to.have.length(1);
    });

    it("throws when the proof decides only some of the asked entries", async function () {
        node = await LightClientNodeFixture.start();
        const contract = await node.deployStoreAndLogContract();
        await node.store(contract, SLOT_ONE, toBeHex(0xaaaa, 32));
        const { proxy, socket } = await node.connectToNodeThroughProxy();
        const reader = readerOver(socket);
        const head = await node.servedHead();
        const read = [contract, node.senderAddress].map((address) => ({
            address,
            slots: [],
            account: true,
            code: false
        }));
        const proofOfFirst = await socket.request("state_getReadProof", [
            [systemAccountKey(contract)],
            head.hash
        ]);

        proxy.answerNextRequest("state_getReadProof", proofOfFirst);
        expect(await rejectionOf(reader.read(head, read))).to.be.instanceOf(
            StorageProofError
        );
        // the node's own proof decides both
        const [ofContract, ofSender] = await reader.read(head, read);
        expect([ofContract.account, ofSender.account]).to.deep.equal([
            {
                nonce: BigInt(
                    await node.provider.getTransactionCount(
                        contract,
                        head.number
                    )
                ),
                balance: await node.provider.getBalance(contract, head.number)
            },
            {
                nonce: BigInt(
                    await node.provider.getTransactionCount(
                        node.senderAddress,
                        head.number
                    )
                ),
                balance: await node.provider.getBalance(
                    node.senderAddress,
                    head.number
                )
            }
        ]);
    });

    it("reads a contract's code without its account", async function () {
        node = await LightClientNodeFixture.start();
        const contract = await node.deployStoreAndLogContract();
        const socket = await node.connectToNode();
        const reader = readerOver(socket);
        const head = await node.servedHead();

        expect(
            await reader.read(head, [
                { address: contract, slots: [], account: false, code: true }
            ])
        ).to.deep.equal([
            {
                address: contract,
                storage: [],
                code: await node.provider.getCode(contract, head.number)
            }
        ]);
    });

    it("fails with the node's own error when the node answers a request with an error", async function () {
        node = await LightClientNodeFixture.start();
        await node.firstBlockSealed();
        const { proxy, socket } = await node.connectToNodeThroughProxy();
        const reader = readerOver(socket);
        const head = await node.servedHead();
        const read = [
            {
                address: node.senderAddress,
                slots: [],
                account: true,
                code: false
            }
        ];

        proxy.failNextRequest("state_getReadProof");
        const failure = await rejectionOf(reader.read(head, read));
        expect(failure).not.to.be.instanceOf(StorageProofError);
        expect(failure)
            .to.be.instanceOf(Error)
            .with.property("message")
            .that.includes("request failed");
        // the node's own answer is accepted next
        expect(await reader.read(head, read)).to.have.length(1);
    });
});
