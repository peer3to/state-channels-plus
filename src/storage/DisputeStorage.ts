import { StateSnapshot } from "@/models";
import { Bytes, ForkId, Hash } from "@/types/types";
import { Codec, Type } from "@/utils";
import {
    DisputeConfirmationStruct,
    DisputeStruct,
    SignedDisputeStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import { ethers } from "ethers";

type StoreOptions = {
    hash?: Hash;
};
type DidIDispute = boolean;

/**
 * The latest point a dispute audit accepted, kept for the reduction of its
 * window: its snapshot, and its state when held.
 */
export type AuditResult = {
    forkId: ForkId;
    latestSnapshot: StateSnapshot;
    encodedLatestState?: Bytes;
};

export class DisputeStorage {
    // ====================================
    // STORAGE MAPS
    // ====================================
    private disputes: Map<Hash, DisputeConfirmationStruct>;
    private disputedForks: Map<ForkId, DidIDispute>;
    // the audit result of each audited dispute, by the dispute's hash
    private auditResults: Map<Hash, AuditResult>;

    constructor() {
        this.disputes = new Map();
        this.disputedForks = new Map();
        this.auditResults = new Map();
    }

    // ====================================
    // CREATE
    // ====================================

    /*────────────────────────────────────────────────────────────────────────────
      STORE  DISPUTE 
    ────────────────────────────────────────────────────────────────────────────*/
    storeDispute(dispute: SignedDisputeStruct, options?: StoreOptions): Hash {
        // Convert SignedDispute to DisputeConfirmation (empty signatures)
        const disputeConfirmation: DisputeConfirmationStruct = {
            signedDispute: dispute,
            signatures: [] // Starts empty, ready for peer confirmations
        };

        return this.storeDisputeConfirmation(disputeConfirmation, options);
    }

    storeDisputedFork(forkId: ForkId, disputed: boolean): void {
        this.disputedForks.set(forkId, disputed);
    }

    /** Stores the audit result of `disputeHash`, replacing an earlier one. */
    storeAuditResult(disputeHash: Hash, result: AuditResult): void {
        this.auditResults.set(disputeHash, result);
    }

    /*────────────────────────────────────────────────────────────────────────────
      STORE DISPUTE CONFIRMATION
    ────────────────────────────────────────────────────────────────────────────*/
    storeDisputeConfirmation(
        disputeConfirmation: DisputeConfirmationStruct,
        options?: StoreOptions
    ): Hash {
        // Determine hash - use provided or compute
        const disputeHash =
            options?.hash ??
            ethers.keccak256(disputeConfirmation.signedDispute.encodedDispute);

        const existingDispute = this.disputes.get(disputeHash);

        if (existingDispute !== undefined) {
            // Merge signatures
            const signaturesSet = new Set(existingDispute.signatures);
            for (const newSignature of disputeConfirmation.signatures) {
                signaturesSet.add(newSignature);
            }

            const mergedDispute: DisputeConfirmationStruct = {
                signedDispute: existingDispute.signedDispute,
                signatures: Array.from(signaturesSet)
            };

            this.disputes.set(disputeHash, mergedDispute);
            return disputeHash;
        }
        // If no existing dispute, store new dispute

        this.disputes.set(disputeHash, disputeConfirmation);
        return disputeHash;
    }

    // ====================================
    // READ
    // ====================================

    getDisputeConfirmation(
        disputeHash: Hash
    ): DisputeConfirmationStruct | undefined {
        return this.disputes.get(disputeHash);
    }

    getDispute(disputeHash: Hash): DisputeStruct | undefined {
        const disputeConfirmation = this.getDisputeConfirmation(disputeHash);
        return disputeConfirmation
            ? Codec.decode(
                  disputeConfirmation.signedDispute.encodedDispute,
                  Type.Dispute
              )
            : undefined;
    }

    didIDispute(forkId: ForkId): DidIDispute {
        return this.disputedForks.get(forkId) ?? false;
    }

    /** The latest snapshot of `snapshotHash` that an audit result holds. */
    getAuditedSnapshot(snapshotHash: Hash): StateSnapshot | undefined {
        for (const { latestSnapshot } of this.auditResults.values())
            if (latestSnapshot.hash === snapshotHash) return latestSnapshot;
        return undefined;
    }

    /** The latest state of `stateHash` that an audit result holds. */
    getAuditedState(stateHash: Hash): Bytes | undefined {
        for (const {
            latestSnapshot,
            encodedLatestState
        } of this.auditResults.values())
            if (
                encodedLatestState !== undefined &&
                latestSnapshot.stateMachineStateHash === stateHash
            )
                return encodedLatestState;
        return undefined;
    }

    // ====================================
    // DELETE
    // ====================================

    /** Drops the audit results of `forkId`; other forks keep theirs. */
    dropAuditResults(forkId: ForkId): void {
        for (const [disputeHash, result] of this.auditResults)
            if (result.forkId === forkId) this.auditResults.delete(disputeHash);
    }

    // ====================================
    // PRIVATE HELPERS
    // ====================================
}
