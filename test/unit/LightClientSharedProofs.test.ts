import StorageProofError from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/StorageProofError";
import { lightClientOverHeldProofs } from "@test/fixtures/lightClient/PushedLightClientFixture";
import { expect } from "chai";
import { getAddress } from "ethers";

const CONTRACT = getAddress("0x5FbDB2315678afecb367f032d93F642f64180aa3");
/** An account the chain holds nothing of. */
const EMPTY = getAddress("0x2000000000000000000000000000000000000002");

describe("LightClient shared proofs", function () {
    it("fails a read that shares a rejected proof with that proof's own error", async function () {
        const { lightClient, reader } = lightClientOverHeldProofs([CONTRACT]);

        // starts the EVM and proves the caller, which asks for no more after it
        await lightClient.call({ to: EMPTY, data: "0x" });
        const asked = reader.requests.length;

        // read A asks for the contract's code, read B for its account: two held requests
        const codeRead = lightClient.getCode(CONTRACT);
        const code = await reader.requestFor(CONTRACT, "code", asked);
        const accountRead = lightClient.getBalance(CONTRACT);
        const account = await reader.requestFor(CONTRACT, "account", asked);
        // read C asks for both and reuses both in-flight proofs
        const callRead = lightClient.call({ to: CONTRACT, data: "0x" });
        const settled = Promise.allSettled([codeRead, accountRead, callRead]);
        // runs start one after the other: once a later one ended, the call waits for both proofs
        await lightClient.call({ to: EMPTY, data: "0x" });

        // the account is rejected first, then the code is answered
        const rejection = new StorageProofError("the node's proof is refused");
        account.reject(rejection);
        reader.answerAccount(code, "0x00");

        const [codeAnswer, accountAnswer, callAnswer] = await settled;
        expect(codeAnswer.status).to.equal("fulfilled");
        expect(accountAnswer).to.deep.include({
            status: "rejected",
            reason: rejection
        });
        expect(callAnswer).to.deep.include({
            status: "rejected",
            reason: rejection
        });
        expect(reader.requests).to.have.length(asked + 2);
    });
});
