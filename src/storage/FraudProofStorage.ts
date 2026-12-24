import { Address, Hash } from "@/types/types";
import { hash } from "@/utils";
import { FraudProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";

export class FraudProofStorage {
    // ====================================
    // STORAGE MAPS
    // ====================================
    private fraudProofs: Map<Hash, FraudProofStruct> = new Map(); // key: fraudProofId
    private participantToProofs: Map<Address, Set<Hash>> = new Map(); // slashed address -> set of fraud proof IDs

    constructor() {}

    // ====================================
    // CREATE
    // ====================================

    storeFraudProof(fraudProof: FraudProofStruct): Hash {
        const proofHash = hash(fraudProof.encodedProof);

        const existing = this.fraudProofs.get(proofHash);
        if (existing) {
            return proofHash;
        }

        // Store the fraud proof
        this.fraudProofs.set(proofHash, fraudProof);

        // Index by every address it slashes
        for (const participant of fraudProof.slashes as Address[]) {
            if (!this.participantToProofs.has(participant)) {
                this.participantToProofs.set(participant, new Set());
            }
            this.participantToProofs.get(participant)!.add(proofHash);
        }

        return proofHash;
    }

    // ====================================
    // READ
    // ====================================

    /** The fraud proofs that slash `participant`, in insertion order. */
    getFraudProofsForParticipant(participant: Address): FraudProofStruct[] {
        const proofIds = this.participantToProofs.get(participant) ?? [];
        return [...proofIds].map((id) => this.fraudProofs.get(id)!);
    }

    getFraudProofByHash(proofHash: Hash): FraudProofStruct | undefined {
        return this.fraudProofs.get(proofHash);
    }

    // ====================================
    // DELETE
    // ====================================

    /** Drops `fraudProof` and its index entries. */
    deleteFraudProof(fraudProof: FraudProofStruct): void {
        const proofHash = hash(fraudProof.encodedProof);
        if (!this.fraudProofs.delete(proofHash)) return;
        for (const participant of fraudProof.slashes as Address[]) {
            const proofIds = this.participantToProofs.get(participant);
            proofIds?.delete(proofHash);
            if (proofIds?.size === 0)
                this.participantToProofs.delete(participant);
        }
    }
}
