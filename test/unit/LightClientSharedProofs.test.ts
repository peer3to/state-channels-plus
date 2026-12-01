import StorageProofError from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/StorageProofError";
import { HeldProofReader } from "@test/fixtures/lightClient/HeldProofReader";
import {
    lightClientOverReader,
    servingNode
} from "@test/fixtures/lightClient/PushedLightClientFixture";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";
import { expect } from "chai";
import { getAddress } from "ethers";

const CONTRACT = getAddress("0x5FbDB2315678afecb367f032d93F642f64180aa3");
/** PUSH1 0, SLOAD, PUSH1 0, MSTORE, PUSH1 32, PUSH1 0, RETURN: returns slot 0. */
const READ_SLOT_ZERO = "0x60005460005260206000f3";
const WORD = `0x${"00".repeat(31)}2a`;

describe("LightClient shared proofs", function () {
    it("fails a read that shares a rejected proof with that proof's own error", async function () {
        const reader = new HeldProofReader(CONTRACT);
        const { logger } = recordingLogger("error");
        const lightClient = lightClientOverReader(
            await servingNode(logger),
            logger,
            reader
        );

        // the call needs the contract's code, which an earlier read proves
        const codeRead = lightClient.getCode(CONTRACT);
        await reader.requested(1);
        reader.requests[0].resolve([
            { address: CONTRACT, storage: [], code: READ_SLOT_ZERO }
        ]);
        await codeRead;

        // read A asks for slot 0, read B for the account: two held requests
        const slotRead = lightClient.getStorageAt(CONTRACT, "0x0");
        await reader.requested(2);
        const accountRead = lightClient.getBalance(CONTRACT);
        await reader.requested(3);
        // read C asks for both and reuses both in-flight proofs; it asks the
        // node only for the caller's account, which is the fourth request
        const callRead = lightClient.call({ to: CONTRACT, data: "0x" });
        await reader.requested(4);
        const settled = Promise.allSettled([slotRead, accountRead, callRead]);

        // request 2 (the account) is rejected first, then request 1 (the slot) answers
        const rejection = new StorageProofError("the node's proof is refused");
        reader.requests[2].reject(rejection);
        reader.requests[1].resolve([{ address: CONTRACT, storage: [WORD] }]);

        const [slot, account, call] = await settled;
        expect(slot.status).to.equal("fulfilled");
        expect(account).to.deep.include({
            status: "rejected",
            reason: rejection
        });
        expect(call).to.deep.include({ status: "rejected", reason: rejection });
    });
});
