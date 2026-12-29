// @spec-test-coverage-ignore: kills whose stored counter lost its premise, shared by the DisputeManager refusal declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { DisputeFraudProofType } from "@/types/sol-enums";
import { Type } from "@/utils";
import { tryDecodeCustomError } from "@/utils/evmErrorHandler";

/**
 * Stores a counter at `peerIndex` that says the encoded dispute lists a slash
 * the chain does not hold, in place of the counter it has. No audit creates
 * it: the chain refuses the upload of such a dispute. The chain refuses that
 * kill of a dispute on chain with RaceConditionOnChainSlashes, and only a
 * fresh audit finds the real verdict.
 */
export async function storeOutdatedSlashCounter(
    h: MathPeerTestHarness,
    peerIndex: number,
    encodedDispute: string
): Promise<void> {
    await h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args, { Codec }) => {
            const dispute = Codec.decode(args.encodedDispute, args.disputeType);
            sm.storage.disputeFraudProofs.deleteFraudProof(dispute);
            sm.disputeValidationService["disputeFraudProofService"][
                "storeFraudProof"
            ](dispute, { type: args.proofType, struct: { __: false } });
            return true;
        },
        {
            encodedDispute,
            disputeType: Type.Dispute as const,
            proofType: DisputeFraudProofType.DisputeOnChainSlashesNotSubset
        }
    );
}

/** {@link storeOutdatedSlashCounter} for the dispute of `disputer` that `peerIndex` already stored a counter for. */
export async function replaceCounterByOutdatedSlash(
    h: MathPeerTestHarness,
    peerIndex: number,
    disputer: string
): Promise<void> {
    const { encodedDispute } = await h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args, { Codec }) => {
            const counter = sm.storage.disputeFraudProofs
                .getDisputeFraudProofs()
                .find(
                    ({ dispute }) => dispute.input.disputer === args.disputer
                );
            if (!counter) throw new Error("The stored counter is missing");
            return {
                encodedDispute: Codec.encode(
                    counter.dispute,
                    args.disputeType
                ) as string
            };
        },
        { disputer, disputeType: Type.Dispute as const }
    );
    await storeOutdatedSlashCounter(h, peerIndex, encodedDispute);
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
        // the node and the accounts serve other tests' channels too
        if (
            transaction.from !== transactionFrom ||
            !String(transaction.data).includes(String(h.channelId).slice(2))
        )
            continue;
        const name = tryDecodeCustomError({ data: log.args.failure })?.name;
        refusals.set(log.transactionHash, [
            ...(refusals.get(log.transactionHash) ?? []),
            name ?? log.args.failure
        ]);
    }
    return [...refusals.values()];
}
