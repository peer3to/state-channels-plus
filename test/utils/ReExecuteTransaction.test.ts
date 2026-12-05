import {
    reExecuteTransaction,
    tryDecodeCustomError
} from "@/utils/evmErrorHandler";
import * as factory from "@test/factory";
import {
    founderSubmitter,
    maxTimestamp,
    rejectionOf
} from "@test/fixtures/ProvenSubmissionFailureStaging";
import { expect } from "chai";

describe("reExecuteTransaction", function () {
    it("a mined transaction that failed with no revert data -> its re-execution without a limit names the chain's refusal as a custom error", async function () {
        const { manager, signer } = await founderSubmitter();
        const signedBlock = factory.signedBlock();
        const timestamp = await maxTimestamp(signer);
        const data = manager.interface.encodeFunctionData("postBlockCalldata", [
            signedBlock,
            timestamp
        ]);
        // gas for the calldata and little else: the transaction is mined
        // and runs out of gas, so its error carries no reason
        const calldataGas = 16n * BigInt((data.length - 2) / 2);
        const tx = await manager.postBlockCalldata(signedBlock, timestamp, {
            gasLimit: 21_000n + calldataGas + 5_000n
        });
        const minedError = await rejectionOf(tx.wait());
        expect(tryDecodeCustomError(minedError)).to.equal(null);

        const reExecuted = await reExecuteTransaction(tx);

        // the factory block names another author than the founder that sends it
        expect(tryDecodeCustomError(reExecuted?.callError)?.name).to.equal(
            "ErrorBlockCalldataMsgSenderNotBlockAuthor"
        );
    });

    it("a mined transaction re-executed with the capped limit it was sent with -> the call runs out of gas the same way: no reason decodes", async function () {
        const { manager, signer } = await founderSubmitter();
        const signedBlock = factory.signedBlock();
        const timestamp = await maxTimestamp(signer);
        const data = manager.interface.encodeFunctionData("postBlockCalldata", [
            signedBlock,
            timestamp
        ]);
        const cappedLimit =
            21_000n + 16n * BigInt((data.length - 2) / 2) + 5_000n;
        const tx = await manager.postBlockCalldata(signedBlock, timestamp, {
            gasLimit: cappedLimit
        });
        await rejectionOf(tx.wait());

        const reExecuted = await reExecuteTransaction(tx, cappedLimit);

        expect(reExecuted).to.not.equal(undefined);
        expect(tryDecodeCustomError(reExecuted!.callError)).to.equal(null);
    });

    it("a mined transaction whose call still passes -> undefined, and nothing is sent again: the sender's nonce stays", async function () {
        const { signer } = await founderSubmitter();
        const address = await signer.getAddress();
        const tx = await signer.sendTransaction({ to: address, value: 1n });
        expect((await tx.wait())?.status).to.equal(1);
        const nonceBefore = await signer.provider!.getTransactionCount(
            address,
            "pending"
        );

        const reExecuted = await reExecuteTransaction(tx);

        expect(reExecuted).to.equal(undefined);
        expect(
            await signer.provider!.getTransactionCount(address, "pending")
        ).to.equal(nonceBefore);
    });
});
