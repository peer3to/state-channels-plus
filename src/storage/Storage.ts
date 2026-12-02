import { BlacklistStorage } from "./BlacklistStorage";
import { BlockCalldataStorage } from "./BlockCalldataStorage";
import { BlockStorage } from "./BlockStorage";
import { DisputeFraudProofStorage } from "./DisputeFraudProofStorage";
import { DisputeStorage } from "./DisputeStorage";
import { EventSyncStorage } from "./EventSyncStorage";
import { ForceExitStorage } from "./ForceExitStorage";
import { ForceJoinStorage } from "./ForceJoinStorage";
import { FraudProofStorage } from "./FraudProofStorage";
import { MessageBlockStorage } from "./MessageBlockStorage";
import { QueueStorage } from "./QueueStorage";
import { StateMachineStateStorage } from "./StateMachineStateStorage";
import {
    type StateSnapshotHash,
    StateSnapshotStorage
} from "./StateSnapshotStorage";
import { StoredProofStorage } from "./StoredProofStorage";

import { TimeoutStorage } from "./TimeoutStorage";
import { StateSnapshot } from "@/models";
import { ForkId, Bytes, Hash } from "@/types/types";
import { Address } from "@/types/types";
import { deepCopyProxy, getChecksumAddress } from "@/utils";

/** What one prune deleted, per store. */
export type PrunedPoints = {
    snapshotCount: number;
    stateCount: number;
};

export class Storage {
    public readonly blocks: BlockStorage;
    public readonly inboundMessages: MessageBlockStorage;
    public readonly outboundMessages: MessageBlockStorage;
    public readonly stateSnapshots: StateSnapshotStorage;
    public readonly stateMachineStates: StateMachineStateStorage;

    public readonly queues: QueueStorage;
    public readonly disputes: DisputeStorage;
    public readonly fraudProofs: FraudProofStorage;
    public readonly disputeFraudProofs: DisputeFraudProofStorage;
    public readonly timeout: TimeoutStorage;
    public readonly forceExit: ForceExitStorage;
    public readonly forceJoin: ForceJoinStorage;
    public readonly blockCalldata: BlockCalldataStorage;
    public readonly eventSync: EventSyncStorage;
    public readonly blacklist: BlacklistStorage;
    public readonly storedProofs: StoredProofStorage;

    // `maxChannelParticipants` comes from the deployed contract, so the queue's
    // retention bound follows the chain instead of restating it.
    constructor(maxChannelParticipants?: number) {
        this.blocks = deepCopyProxy(new BlockStorage());
        this.inboundMessages = deepCopyProxy(new MessageBlockStorage());
        this.outboundMessages = deepCopyProxy(new MessageBlockStorage());
        this.stateSnapshots = deepCopyProxy(new StateSnapshotStorage());
        this.stateMachineStates = deepCopyProxy(new StateMachineStateStorage());

        this.queues = deepCopyProxy(new QueueStorage(maxChannelParticipants));
        this.disputes = deepCopyProxy(new DisputeStorage());
        this.fraudProofs = deepCopyProxy(new FraudProofStorage());
        this.disputeFraudProofs = deepCopyProxy(new DisputeFraudProofStorage());
        this.timeout = deepCopyProxy(new TimeoutStorage());
        this.forceExit = deepCopyProxy(new ForceExitStorage());
        this.forceJoin = deepCopyProxy(new ForceJoinStorage());
        this.blockCalldata = deepCopyProxy(new BlockCalldataStorage());
        this.eventSync = deepCopyProxy(new EventSyncStorage());
        this.blacklist = deepCopyProxy(new BlacklistStorage());
        // immutable: its readers are on hot paths and take no copy
        this.storedProofs = new StoredProofStorage();
        return deepCopyProxy(this);
    }

    /**
     * Deletes the snapshots of `forkId` in neither set and the states no
     * held snapshot needs: those of `statefulHashes` keep their state, the
     * others of `pointHashes` do not. The fork genesis is kept, with its
     * state only when it is in `statefulHashes`. The points of the blocks
     * dispute audits replayed are kept with their states.
     */
    prunePoints(
        forkId: ForkId,
        statefulHashes: ReadonlySet<StateSnapshotHash>,
        pointHashes: ReadonlySet<StateSnapshotHash>
    ): PrunedPoints {
        const genesis = this.stateSnapshots.getGenesisSnapshotByForkId(forkId);
        const stateful = new Set([
            ...statefulHashes,
            ...this.blocks.getStateSnapshotHashes(forkId)
        ]);
        const stateless = new Set(
            [...pointHashes, ...(genesis ? [genesis.hash] : [])].filter(
                (snapshotHash) => !stateful.has(snapshotHash)
            )
        );
        const statelessStateHashes = [...stateless].flatMap(
            (snapshotHash) =>
                this.stateSnapshots.getStateSnapshotByHash(snapshotHash)
                    ?.stateMachineStateHash ?? []
        );
        const deletedStateHashes = this.stateSnapshots.deleteSnapshotsExcept(
            forkId,
            new Set([...stateful, ...stateless])
        );
        return {
            snapshotCount: deletedStateHashes.length,
            stateCount: this.deleteUnreferencedStates(
                [...deletedStateHashes, ...statelessStateHashes],
                stateless
            )
        };
    }

    /**
     * Deletes everything of `forkId`, a fork the chain anchor left: the
     * blocks dispute audits replayed, its snapshots (its genesis too) and
     * their states.
     */
    pruneFork(forkId: ForkId): PrunedPoints {
        this.blocks.deleteFork(forkId);
        const deletedStateHashes = this.stateSnapshots.deleteFork(forkId);
        return {
            snapshotCount: deletedStateHashes.length,
            stateCount: this.deleteUnreferencedStates(deletedStateHashes)
        };
    }

    /** The snapshot of `snapshotHash`: a held one, else a dispute audit result's. */
    getSnapshotIncludingAudited(snapshotHash: Hash): StateSnapshot | undefined {
        return (
            this.stateSnapshots.getStateSnapshotByHash(snapshotHash) ??
            this.disputes.getAuditedSnapshot(snapshotHash)
        );
    }

    /** The state of `stateHash`: a held one, else a dispute audit result's. */
    getStateIncludingAudited(stateHash: Hash): Bytes | undefined {
        return (
            this.stateMachineStates.getStateMachineState(stateHash) ??
            this.disputes.getAuditedState(stateHash)
        );
    }

    getGenesisStateMachineState(forkId: ForkId): Bytes | undefined {
        const genesisSnapshot =
            this.stateSnapshots.getGenesisSnapshotByForkId(forkId);
        if (!genesisSnapshot) {
            return undefined;
        }
        const stateMachineStateHash =
            genesisSnapshot.snapshotData.stateMachineStateHash;

        return this.stateMachineStates.getStateMachineState(
            stateMachineStateHash
        );
    }

    getParticipantsUnionFromSnapshots(
        previous?: StateSnapshot,
        resulting?: StateSnapshot
    ): Address[] {
        const participants = new Set<Address>();
        for (const snapshot of [previous, resulting]) {
            for (const participant of snapshot?.snapshotData.participants ??
                []) {
                participants.add(getChecksumAddress(participant));
            }
        }
        return [...participants];
    }

    /**
     * Deletes each of `stateHashes` that no held snapshot references, except
     * those of `excludedSnapshotHashes` (snapshots kept without their
     * state). States are hash-keyed, so one state can back several
     * snapshots. Returns how many were deleted.
     */
    private deleteUnreferencedStates(
        stateHashes: Hash[],
        excludedSnapshotHashes?: ReadonlySet<Hash>
    ): number {
        const referenced = this.stateSnapshots.getReferencedStateHashes(
            excludedSnapshotHashes
        );
        let deletedCount = 0;
        for (const stateHash of new Set(stateHashes))
            if (
                !referenced.has(stateHash) &&
                this.stateMachineStates.deleteStateMachineState(stateHash)
            )
                deletedCount++;
        return deletedCount;
    }
}
