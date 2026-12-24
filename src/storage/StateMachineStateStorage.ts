import { Hash, Bytes } from "@/types/types";
import { ethers } from "ethers";

/**
 * Who keeps a stored state: a fork's state proof (its final point and tail)
 * or a fork's audit results kept for reduction.
 */
export type StateOwner = string;

/**
 * Full state-machine states by hash. Snapshots of different blocks can share
 * one state, so a state is kept while any owner holds it and deleted with its
 * last owner.
 */
export class StateMachineStateStorage {
    private statesByHash: Map<Hash, Bytes>;
    private ownersByHash: Map<Hash, Set<StateOwner>>;

    constructor() {
        this.statesByHash = new Map();
        this.ownersByHash = new Map();
    }

    // ====================================
    // CREATE
    // ====================================

    /** Stores `encodedState` and adds `owner` to its owners. */
    retain(owner: StateOwner, hash: Hash, encodedState: Bytes): Hash {
        if (ethers.keccak256(encodedState) !== hash)
            throw new Error(
                `StateMachineStateStorage - state does not hash to ${hash}`
            );
        this.statesByHash.set(hash, encodedState);
        const owners = this.ownersByHash.get(hash) ?? new Set();
        owners.add(owner);
        this.ownersByHash.set(hash, owners);
        return hash;
    }

    // ====================================
    // READ
    // ====================================

    getStateMachineState(hash: Hash): Bytes | undefined {
        return this.statesByHash.get(hash);
    }

    // ====================================
    // DELETE
    // ====================================

    /** Drops `owner`; the state goes with its last owner. */
    release(owner: StateOwner, hash: Hash): void {
        const owners = this.ownersByHash.get(hash);
        if (!owners?.delete(owner) || owners.size > 0) return;
        this.ownersByHash.delete(hash);
        this.statesByHash.delete(hash);
    }
}
