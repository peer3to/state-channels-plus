import { AuditResultStorage } from "./AuditResultStorage";
import { BlacklistStorage } from "./BlacklistStorage";
import { BlockCalldataStorage } from "./BlockCalldataStorage";
import { DisputeFraudProofStorage } from "./DisputeFraudProofStorage";
import { DisputeStorage } from "./DisputeStorage";
import { EventSyncStorage } from "./EventSyncStorage";
import { ForceExitStorage } from "./ForceExitStorage";
import { ForceJoinStorage } from "./ForceJoinStorage";
import { FraudProofStorage } from "./FraudProofStorage";
import { MessageBlockStorage } from "./MessageBlockStorage";
import { QueueStorage } from "./QueueStorage";
import { StateMachineStateStorage } from "./StateMachineStateStorage";
import { StateProofStorage } from "./StateProofStorage";
import { StateSnapshotStorage } from "./StateSnapshotStorage";

import { TimeoutStorage } from "./TimeoutStorage";
import { deepCopyProxy } from "@/utils";

export class Storage {
    public readonly inboundMessages: MessageBlockStorage;
    public readonly outboundMessages: MessageBlockStorage;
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
    /**
     * The state proof's stores: each held fork's proof with its blocks, the
     * snapshots (fork genesis included), the full states, and the audit
     * results. Only the state proof module reads and writes them.
     */
    public readonly stateProof: StateProofStorage;
    public readonly stateSnapshots: StateSnapshotStorage;
    public readonly stateMachineStates: StateMachineStateStorage;
    public readonly auditResults: AuditResultStorage;

    // `maxChannelParticipants` comes from the deployed contract, so the queue's
    // retention bound follows the chain instead of restating it.
    constructor(maxChannelParticipants?: number) {
        this.inboundMessages = deepCopyProxy(new MessageBlockStorage());
        this.outboundMessages = deepCopyProxy(new MessageBlockStorage());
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
        this.stateProof = deepCopyProxy(new StateProofStorage());
        this.stateSnapshots = deepCopyProxy(new StateSnapshotStorage());
        this.stateMachineStates = deepCopyProxy(new StateMachineStateStorage());
        this.auditResults = deepCopyProxy(new AuditResultStorage());
        return deepCopyProxy(this);
    }
}
