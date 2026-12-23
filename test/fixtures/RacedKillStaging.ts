// @spec-test-coverage-ignore: kills whose stored counter lost its premise, shared by the DisputeManager refusal declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { tryDecodeCustomError } from "@/utils/evmErrorHandler";

/**
 * Replaces the counter `peerIndex` stored for `disputer`'s dispute by one
 * that says the dispute lists a slash the chain does not hold. The dispute
 * lists only recorded slashes, so the chain refuses that kill with
 * RaceConditionOnChainSlashes, and only a fresh audit finds the real reason.
 */
export async function storeOutdatedSlashCounter(
    h: MathPeerTestHarness,
    peerIndex: number,
    disputer: string
): Promise<void> {
    await h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) => {
            const counters = sm.storage.disputeFraudProofs;
            const counter = counters
                .getDisputeFraudProofs()
                .find(
                    ({ dispute }) => dispute.input.disputer === args.disputer
                );
            if (!counter) throw new Error("The stored counter is missing");
            counters.deleteFraudProof(counter.dispute);
            sm.disputeValidationService[
                "disputeFraudProofService"
            ].createDisputeOnChainSlashesNotSubset(counter.dispute);
            return true;
        },
        { disputer }
    );
}

/** The error names of the calls the chain refused in each transaction of this channel's independent bundles. */
export async function refusedBundleCalls(
    h: MathPeerTestHarness,
    transactionFrom: string
): Promise<string[][]> {
    const logs = await h.channelManager.queryFilter(
        h.channelManager.filters.MulticallCallFailed()
    );
    const refusals = new Map</* transaction hash */ string, string[]>();
    for (const log of logs) {
        const transaction = await log.getTransaction();
        if (transaction.from !== transactionFrom) continue;
        const name = tryDecodeCustomError({ data: log.args.failure })?.name;
        refusals.set(log.transactionHash, [
            ...(refusals.get(log.transactionHash) ?? []),
            name ?? log.args.failure
        ]);
    }
    return [...refusals.values()];
}
