import { ForkId, Hash, Timestamp } from "@/types/types";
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

export class DisputeStorage {
    // ====================================
    // STORAGE MAPS
    // ====================================
    private disputes: Map<Hash, DisputeConfirmationStruct>;
    private disputedForks: Map<ForkId, DidIDispute>;
    /**
     * each disputed fork's window creation timestamp, from its dispute
     * events; dropped when a handled kill leaves no dispute in the window
     */
    private windowCreations: Map<ForkId, Timestamp>;

    constructor() {
        this.disputes = new Map();
        this.disputedForks = new Map();
        this.windowCreations = new Map();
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

    storeWindowCreation(forkId: ForkId, created: Timestamp): void {
        this.windowCreations.set(forkId, created);
    }

    /** Forgets the fork's window creation once no dispute in it survives. */
    dropWindowCreation(forkId: ForkId): void {
        this.windowCreations.delete(forkId);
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

    /** The creation timestamp of the fork's dispute window, once an event named it. */
    getWindowCreation(forkId: ForkId): Timestamp | undefined {
        return this.windowCreations.get(forkId);
    }

    didIDispute(forkId: ForkId): DidIDispute {
        return this.disputedForks.get(forkId) ?? false;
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

    /** Drops a fork's disputes and own-upload marker once its reduction is final on chain. */
    deleteFork(forkId: ForkId): void {
        this.disputedForks.delete(forkId);
        this.windowCreations.delete(forkId);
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
