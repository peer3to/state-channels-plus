import type { ChecksumAddress } from "@/types/types";

/**
 * Why a threshold participant gave no valid join countersignature:
 * "unreachable": no transport after the reachability grace;
 * "no-answer": the request failed (timeout, disconnect, remote error);
 * "wrong-signer": the answer is not this participant's signature;
 * "other-snapshot": it signed for another snapshot than the collector read, so
 * one of the two chain views is behind.
 */
export type JoinCollectionFailureReason =
    | "unreachable"
    | "no-answer"
    | "wrong-signer"
    | "other-snapshot";

export type JoinCollectionFailure = {
    participant: ChecksumAddress;
    reason: JoinCollectionFailureReason;
    detail: string;
};

/**
 * The network gave no valid countersignature from one or more threshold
 * participants, so no join confirmation exists. Chain reads and local
 * signing never raise this error.
 */
export class JoinCollectionError extends Error {
    constructor(readonly failures: JoinCollectionFailure[]) {
        super(
            `collectJoinChannelConfirmation: collection failed: ${failures
                .map(
                    ({ participant, reason, detail }) =>
                        `${participant} (${reason}: ${detail})`
                )
                .join(", ")}`
        );
        this.name = "JoinCollectionError";
    }

    /** Whether every failure is a chain view that is behind: a later collection can succeed. */
    isSnapshotRace(): boolean {
        return this.failures.every(({ reason }) => reason === "other-snapshot");
    }
}
