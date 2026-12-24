// @spec-test-coverage-ignore: kills of an audited invalid dispute through the public submission method, shared by the dispute declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { DisputeEthersType } from "@/types/disputes";
import type { Address, ForkId } from "@/types/types";

/** How a peer's kill through `dispute(forkId, { kill })` ended. */
export type StoredDisputeKill = {
    /** The rejection message, or "" when it resolved. */
    rejected: string;
    /** The own-upload marker right after. */
    disputed: boolean;
};

/**
 * `killerIndex` kills the first dispute it stored a counter for (`disputer`'s
 * dispute of `forkId`, when named), with the evidence its audit hands over:
 * the dispute, the auditing data it was committed with and the window's
 * evidence period.
 * With `isOwnDisputeAccepted`, the killer's own dispute counts as accepted
 * for the call, so the kill goes alone; without, it goes with the
 * killer's dispute while the evidence period is open. With `isCounterLost`,
 * the killer drops its stored counter first, as after a kill whose
 * WrongGenesis proof lost its genesis.
 */
export async function killStoredDispute(
    h: MathPeerTestHarness,
    killerIndex: number,
    options: {
        isOwnDisputeAccepted: boolean;
        disputer?: Address;
        forkId?: ForkId;
        isCounterLost?: boolean;
    }
): Promise<StoredDisputeKill> {
    return h.execOnHost(
        h.getPeer(killerIndex),
        async (sm, args, { ethers }) => {
            const dispute = sm.storage.disputeFraudProofs
                .getDisputeFraudProofs()
                .find(
                    ({ dispute: { input } }) =>
                        (!args.disputer || input.disputer === args.disputer) &&
                        (!args.forkId || input.forkId === args.forkId)
                )?.dispute;
            if (!dispute) throw new Error("The dispute to kill is missing");
            const forkId = String(dispute.input.forkId);
            const contract = sm.stateChannelManagerContract;
            const created = await contract.getDisputeWindowCreationTimestamp(
                sm.channelId,
                forkId
            );
            // the auditing data is in the commit's log only
            const commits = dispute.postedAuditingData
                ? await contract.queryFilter(
                      contract.filters.DisputeCommittedWithAuditingData(
                          sm.channelId
                      )
                  )
                : [];
            const auditingData = commits.find((log) => {
                const [{ input }] = ethers.AbiCoder.defaultAbiCoder().decode(
                    [args.disputeType],
                    log.args.disputeConfirmation.signedDispute.encodedDispute
                );
                return (
                    input.disputer === dispute.input.disputer &&
                    input.forkId === forkId
                );
            })?.args.disputeAuditingData;
            if (args.isCounterLost)
                sm.storage.disputeFraudProofs.deleteFraudProof(dispute);
            const disputes = sm.storage.disputes;
            const wasAccepted = disputes.didIDispute(forkId);
            if (args.isOwnDisputeAccepted)
                disputes.storeDisputedFork(forkId, true);
            let rejected = "";
            try {
                await sm.disputeManager.dispute(forkId, {
                    kill: {
                        dispute,
                        auditingData,
                        evidencePeriodEnd:
                            Number(created) + sm.timeConfig.evidenceTime
                    }
                });
            } catch (error) {
                rejected =
                    error instanceof Error ? error.message : String(error);
            } finally {
                if (args.isOwnDisputeAccepted)
                    disputes.storeDisputedFork(forkId, wasAccepted);
            }
            return { rejected, disputed: disputes.didIDispute(forkId) };
        },
        {
            disputeType: DisputeEthersType,
            isOwnDisputeAccepted: options.isOwnDisputeAccepted,
            disputer: options.disputer,
            forkId: options.forkId,
            isCounterLost: options.isCounterLost
        },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
}
