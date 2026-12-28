import { ForkId, Hash } from "@/types/types";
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

/** Our part in the dispute of a fork; an entry means our proof of it is frozen. */
type OwnDispute = {
    /** we signed a dispute of the fork, our own or a merged one: the freeze is permanent */
    hasSigned: boolean;
    /** the chain accepted a dispute of ours */
    isAccepted: boolean;
    /** the outcome (`outputSnapshotDataHash`) of the merged dispute we signed */
    signedOutcome?: Hash;
};

export class DisputeStorage {
    // ====================================
    // STORAGE MAPS
    // ====================================
    private disputes: Map<Hash, DisputeConfirmationStruct>;
    private ownDisputes: Map<ForkId, OwnDispute>;

    constructor() {
        this.disputes = new Map();
        this.ownDisputes = new Map();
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

    /** Freezes `forkId`, or releases it while we signed no dispute of it. */
    storeDisputedFork(forkId: ForkId, disputed: boolean): void {
        const own = this.ownDisputes.get(forkId);
        if (disputed && !own)
            this.ownDisputes.set(forkId, {
                hasSigned: false,
                isAccepted: false
            });
        if (!disputed && !own?.hasSigned) this.ownDisputes.delete(forkId);
    }

    /**
     * Freezes `forkId` for good, before our signature on a dispute of it is
     * sent. `outcome` is a merged dispute's: we never sign another one.
     */
    storeSignedDispute(forkId: ForkId, outcome?: Hash): void {
        const own = this.ownDisputes.get(forkId);
        if (outcome && own?.signedOutcome && own.signedOutcome !== outcome)
            throw new Error(
                `DisputeStorage - another outcome of fork ${forkId} is signed: ${own.signedOutcome}`
            );
        this.ownDisputes.set(forkId, {
            hasSigned: true,
            isAccepted: own?.isAccepted ?? false,
            signedOutcome: own?.signedOutcome ?? outcome
        });
    }

    storeAcceptedDispute(forkId: ForkId): void {
        this.ownDisputes.set(forkId, {
            ...this.ownDisputes.get(forkId),
            hasSigned: true,
            isAccepted: true
        });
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

    /** Whether our proof of `forkId` is frozen. */
    didIDispute(forkId: ForkId): DidIDispute {
        return this.ownDisputes.has(forkId);
    }

    /** Whether we signed a dispute of `forkId`: its freeze is permanent. */
    hasSignedDispute(forkId: ForkId): boolean {
        return this.ownDisputes.get(forkId)?.hasSigned ?? false;
    }

    /** Whether the chain accepted a dispute of ours. */
    isOwnDisputeAccepted(forkId: ForkId): boolean {
        return this.ownDisputes.get(forkId)?.isAccepted ?? false;
    }

    /** The outcome of the merged dispute of `forkId` we signed. */
    getSignedOutcome(forkId: ForkId): Hash | undefined {
        return this.ownDisputes.get(forkId)?.signedOutcome;
    }

    /** Whether a dispute of `forkId` is stored. */
    hasDispute(forkId: ForkId): boolean {
        for (const confirmation of this.disputes.values())
            if (this.forkOf(confirmation) === forkId) return true;
        return false;
    }

    // ====================================
    // DELETE
    // ====================================

    /** Drops a fork's disputes and our part in them once its reduction is final on chain. */
    deleteFork(forkId: ForkId): void {
        this.ownDisputes.delete(forkId);
        for (const [disputeHash, confirmation] of this.disputes)
            if (this.forkOf(confirmation) === forkId)
                this.disputes.delete(disputeHash);
    }

    // ====================================
    // PRIVATE HELPERS
    // ====================================

    private forkOf(confirmation: DisputeConfirmationStruct): ForkId {
        return Codec.decode(
            confirmation.signedDispute.encodedDispute,
            Type.Dispute
        ).input.forkId as ForkId;
    }
}
