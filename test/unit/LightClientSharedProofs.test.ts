import StorageProofError from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/StorageProofError";
import { sleep } from "@/utils";
import { HeldProofReader } from "@test/fixtures/lightClient/HeldProofReader";
import { lightClientOverReader } from "@test/fixtures/lightClient/PushedLightClientFixture";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";
import { expect } from "chai";
import { getAddress } from "ethers";

const CONTRACT = getAddress("0x5FbDB2315678afecb367f032d93F642f64180aa3");
/** An account the chain holds nothing of. */
const EMPTY = getAddress("0x2000000000000000000000000000000000000002");

describe("LightClient shared proofs", function () {
    it("fails a read that shares a rejected proof with that proof's own error", async function () {
        const reader = new HeldProofReader(CONTRACT);
        const { logger } = recordingLogger("error");
        const lightClient = lightClientOverReader(logger, reader);

        // starts the EVM and proves the caller, which asks for no more after it
        await lightClient.call({ to: EMPTY, data: "0x" });
        const asked = reader.requests.length;

        // read A asks for the contract's code, read B for its account: two held requests
        const codeRead = lightClient.getCode(CONTRACT);
        await reader.requested(asked + 1);
        const accountRead = lightClient.getBalance(CONTRACT);
        await reader.requested(asked + 2);
        // read C asks for both and reuses both in-flight proofs
        const callRead = lightClient.call({ to: CONTRACT, data: "0x" });
        const settled = Promise.allSettled([codeRead, accountRead, callRead]);
        // nothing the call does before it waits for them takes a turn of the event loop
        await sleep(0);

        // the account is rejected first, then the code is answered
        const rejection = new StorageProofError("the node's proof is refused");
        reader.requests[asked + 1].reject(rejection);
        reader.requests[asked].resolve([
            { address: CONTRACT, storage: [], code: "0x00" }
        ]);

        const [code, account, call] = await settled;
        expect(code.status).to.equal("fulfilled");
        expect(account).to.deep.include({
            status: "rejected",
            reason: rejection
        });
        expect(call).to.deep.include({ status: "rejected", reason: rejection });
        expect(reader.requests).to.have.length(asked + 2);
    });
});
