import { Address, Hash } from "@/types/types";
import { hash } from "@/utils";
import { FraudProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";

export class FraudProofStorage {
    // ====================================
    // STORAGE MAPS
    // ====================================
    private fraudProofs: Map<Hash, FraudProofStruct> = new Map(); // key: fraudProofId
    private participantToProofs: Map<Address, Set<Hash>> = new Map(); // participant -> set of fraud proof IDs

    constructor() {}

    // ====================================
    // CREATE
    // ====================================

    /**
     * Stores `fraudProof` once, indexed under each of `participants`: the
     * addresses it slashes (its `participant` unless the proof slashes a set).
     */
    storeFraudProof(
        fraudProof: FraudProofStruct,
        participants: Address[] = [fraudProof.participant as Address]
    ): Hash {
        const proofHash = hash(fraudProof.encodedProof);

        const existing = this.fraudProofs.get(proofHash);
        if (existing) {
            return proofHash;
        }

        // Store the fraud proof
        this.fraudProofs.set(proofHash, fraudProof);

        // Index by participant
        for (const participant of participants) {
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

    /**
     * Get all fraud proofs for a specific participant, in insertion order
     */
    getFraudProofsForParticipant(participant: Address): FraudProofStruct[] {
        const proofIds = this.participantToProofs.get(participant) ?? [];
        return [...proofIds].map((id) => this.fraudProofs.get(id)!);
    }

    getFraudProofByHash(proofHash: Hash): FraudProofStruct | undefined {
        return this.fraudProofs.get(proofHash);
    }
}
