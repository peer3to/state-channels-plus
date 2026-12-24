import { ForkId, Timestamp } from "@/types/types";

/**
 * A sync step's verdict on its peer, and a whole sync's. The steps know
 * no roles: the top level of the sync decides what a verdict means for
 * this node.
 */
export enum SyncVerdict {
    /** a step: the payload passed it; a sync: verified and applied */
    Verified = "verified",
    /** the responder's fault */
    Rejected = "rejected",
    /** no verdict on the responder */
    Abstained = "abstained",
    /** the responder is still in its own initial sync: no verdict on it */
    ResponderSyncing = "responderSyncing",
    /** the responder still serves the fork the last reduction replaced, in the grace period after it: no verdict on it */
    OutdatedFork = "outdatedFork",
    /** no proven fault, but the responder may have caused it: silence and a lost connection too */
    Suspected = "suspected",
    /** this node aborted the channel during the sync: no verdict on the responder, nothing follows */
    Aborted = "aborted"
}

/**
 * A sync's or a step's result: a rejection or suspicion carries its
 * reason. A sync whose proof passed every check carries the fork it proved
 * latest: verified, or abstained when this node took nothing of it. An
 * outdated fork carries the chain time its grace period ends at.
 */
export type SyncResult = {
    reason?: string;
    provenForkId?: ForkId;
} & (
    | { verdict: Exclude<SyncVerdict, SyncVerdict.OutdatedFork> }
    | { verdict: SyncVerdict.OutdatedFork; graceEnd: Timestamp }
);

export const ABORTED: SyncResult = { verdict: SyncVerdict.Aborted };

export const RESPONDER_SYNCING_RESULT: SyncResult = {
    verdict: SyncVerdict.ResponderSyncing
};

export function verified(provenForkId: ForkId): SyncResult {
    return { verdict: SyncVerdict.Verified, provenForkId };
}

export function reject(reason: string): SyncResult {
    return { verdict: SyncVerdict.Rejected, reason };
}

/** No verdict; `provenForkId`: the fork a checked proof proved latest. */
export function abstain(provenForkId?: ForkId): SyncResult {
    return provenForkId === undefined
        ? { verdict: SyncVerdict.Abstained }
        : { verdict: SyncVerdict.Abstained, provenForkId };
}

export function outdatedFork(graceEnd: Timestamp): SyncResult {
    return { verdict: SyncVerdict.OutdatedFork, graceEnd };
}

export function suspect(reason: string): SyncResult {
    return { verdict: SyncVerdict.Suspected, reason };
}
