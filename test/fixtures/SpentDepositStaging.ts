// @spec-test-coverage-ignore: shared staging; executable evidence belongs to its calling test declarations
import type { Address } from "@/types/types";
import { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { SPENDABLE_DEPOSIT_MATH_HARNESS_DEPLOYMENT } from "@test/harness/core/defaultMathHarnessDeployment";
import { waitFor } from "@test/utils/waitFor";
import { SpendableDepositMathConsumerFacet__factory } from "@typechain-types";
import { ethers } from "ethers";

type SpentDeposit = {
    higher: ReturnType<MathPeerTestHarness["control"]>;
    lowerAddress: Address;
    timeoutMs: number;
    /** The lower peer funds its deposit again and sends the higher peer's failed opening once more. */
    restoreDepositAndResendOpening: () => Promise<void>;
};

/**
 * Matches two peers and parks the higher peer's opening before `step`. The
 * lower peer, which signed the terms, then spends its deposit on chain, and
 * the opening goes on to `check`.
 */
export async function withSpentLowerDeposit(
    step: "simulate" | "send",
    check: (staged: SpentDeposit) => Promise<void>
): Promise<void> {
    // a standalone harness: its consumer fails the deposit of a participant that spent it
    const h = new MathPeerTestHarness(
        SPENDABLE_DEPOSIT_MATH_HARNESS_DEPLOYMENT
    );
    try {
        await h.setup(2, { autoConnect: false });
        const [lowerIndex, higherIndex] = h.network.lobbyRoleIndices();
        const lower = h.getPeer(lowerIndex);
        const higher = h.control(h.getPeer(higherIndex));
        const consumer = SpendableDepositMathConsumerFacet__factory.connect(
            await h.channelManager.getAddress(),
            lower.signer
        );
        const setDepositSpent = async (spent: boolean) => {
            await (await consumer.setDepositSpent(spent)).wait();
        };
        const timeoutMs = h.event.protocolEventTimeoutMs({
            withFirstBlockGrace: true
        });
        const topic = ethers.id(`e2e-lobby-spent-deposit-${step}`);

        await higher.stub.stubHoldOpeningSubmission(step).request();
        try {
            await h.network.joinLobby([lowerIndex, higherIndex], topic);
            await waitFor(
                async () =>
                    (await higher.stub
                        .getHeldOpeningSubmissionCount()
                        .request()) === 1,
                timeoutMs
            );
            await setDepositSpent(true);
            await higher.stub.releaseOpeningSubmission().request();
            await check({
                higher,
                lowerAddress: lower.address,
                timeoutMs,
                restoreDepositAndResendOpening: async () => {
                    await setDepositSpent(false);
                    const [hash] = await higher.stub
                        .getOpeningTransactionHashes()
                        .request();
                    const failed =
                        await lower.signer.provider?.getTransaction(hash);
                    if (!failed) throw new Error("the failed opening is gone");
                    const resent = await lower.signer.sendTransaction({
                        to: failed.to,
                        data: failed.data,
                        gasLimit: failed.gasLimit
                    });
                    await resent.wait();
                }
            });
        } finally {
            // the deployment and the accounts are shared by later tests
            await setDepositSpent(false);
            // the lower peer's signed attempt outlives the test, so the cleanup ends its lobby join
            await higher.stub.restoreOpeningSubmission().request();
        }
    } finally {
        await h.cleanup();
    }
}
