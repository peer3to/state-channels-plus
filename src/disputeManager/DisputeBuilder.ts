import { STALE_FRAUD_PROOF_RACES } from "./DisputeBundleSender";
import { StateSnapshot } from "../models";
import { Address, ForkId, Hash } from "../types/types";
import type StateManager from "@/stateManager/StateManager";
import {
    ProofScope,
    type BuiltStateProof
} from "@/stateProof/StateProofModule";
import { FraudProofType, toSolidityFraudProofType } from "@/types/sol-enums";
import {
    hash,
    intersection,
    Codec,
    Type,
    SignatureUtils,
    getChecksumAddress,
    Logger,
    tryDecodeCustomError
} from "@/utils";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { SnapshotDataStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import {
    DisputeConfirmationStruct,
    DisputeStruct,
    DisputeAuditingDataStruct,
    DisputeInputStruct,
    ReduceOutputStructOutput,
    TimeoutStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import {
    FraudProofStruct,
    StateProofStruct
} from "@typechain-types/contracts/V1/types/ProofTypes";
import { ethers, BytesLike } from "ethers";
import { isEqual } from "lodash";

/** Our dispute as built, before it is signed. */
export type BuiltDispute = {
    dispute: DisputeStruct;
    auditingData: DisputeAuditingDataStruct;
    fraudProofsToApply: FraudProofStruct[];
    observedOnChainSlashes: Address[];
};

/** What a dispute is built from; equal inputs build an equal dispute. */
type DisputeInputs = {
    fraudProofsToApply: FraudProofStruct[];
    builtStateProof: BuiltStateProof;
    latestStateSnapshot: StateSnapshot;
    latestStateMachineState: BytesLike;
    /** the full state at the proof's final point, read with the proof: a finality move during construction prunes it */
    finalizedState: BytesLike;
    onChainSlashes: Address[];
    observedOnChainSlashes: Address[];
    timeout: TimeoutStruct;
    selfRemoval: boolean;
    inboundHead: { hash: Hash; height: number };
    /** the chain's anchor when the inputs were read */
    onChainSnapshot: StateSnapshot;
};

/**
 * What a reduction takes from its disputes alone. Slashes and the inbound head
 * come from the chain, and a self-removal continues without the dispute. The
 * timeout's other fields only prove it: two honest timeouts of one writer can
 * differ in them.
 */
function getDecision({ latestBlock, timeout }: ReduceOutputStructOutput) {
    return {
        latestBlock,
        timedOutParticipant: timeout.participant,
        timedOutBlockHeight: timeout.blockHeight
    };
}

/** Two reads of a fork's inputs with the same fingerprint build the same dispute. */
function fingerprintOf({
    builtStateProof,
    finalizedState: _finalizedState,
    onChainSnapshot,
    ...inputs
}: DisputeInputs): string {
    return ethers.id(
        JSON.stringify(
            {
                ...inputs,
                onChainSnapshot: onChainSnapshot.hash,
                stateProof: hash(
                    Codec.encode(builtStateProof.stateProof, Type.StateProof)
                )
            },
            (_key, value: unknown) =>
                typeof value === "bigint" ? value.toString() : value
        )
    );
}

/**
 * Builds this peer's dispute of a fork and decides whether it adds evidence to
 * another peer's dispute. The dispute it uploads is always built from
 * current storage. For the comparisons the inputs are its fingerprint: while
 * a fork's inputs are unchanged, the dispute built from them is reused,
 * unless it omits its auditing data and the chain no longer allows that.
 */
export default class DisputeBuilder {
    private readonly built = new Map<
        ForkId,
        { fingerprint: string; dispute: DisputeStruct }
    >();

    constructor(
        private readonly stateManager: StateManager,
        private readonly logger: Logger
    ) {}

    /**
     * Whether this node should add its own dispute to the window of `forkId`
     * next to the audited `dispute`, when it has not disputed the fork yet. A leaving node (the force-exit flag) answers yes
     * at once, without a comparison: any dispute makes it submit its
     * self-removal dispute. Otherwise each audited dispute is compared on its
     * own: another dispute that outranks ours can still be killed, so an
     * answer against one dispute says nothing about the next. A dispute our
     * audit skips as proven losing always answers yes: our view ranks above
     * it, and reduction needs it.
     */
    public canAddEvidence(
        forkId: ForkId,
        dispute: DisputeStruct
    ): Promise<boolean> {
        if (this.stateManager.storage.forceExit.getForceExit())
            return Promise.resolve(true);
        return this.hasMoreEvidence(forkId, dispute);
    }

    /**
     * Whether the window's reduction reaches another latest block or times out
     * another writer without `ourDispute`, which came too late, next to the `standing`
     * ones.
     */
    public async isViewMissing(
        ourDispute: DisputeStruct,
        standing: DisputeStruct[]
    ): Promise<boolean> {
        return !isEqual(
            getDecision(await this.reduce(standing)),
            getDecision(await this.reduce([...standing, ourDispute]))
        );
    }

    /** Drops the fork's dispute built for comparisons: after a kill or the fork's committed reduced result. */
    public clearCache(forkId: ForkId): void {
        this.built.delete(forkId);
    }

    /**
     * This peer's dispute of `forkId` from its maintained proof through the
     * tip (frozen while we dispute). `expectedSlashes` are slashes a kill in
     * the same bundle lands first. undefined when this node keeps no
     * proof of the fork or its proof is not provable yet.
     */
    public async constructDispute(
        forkId: ForkId,
        options?: { expectedSlashes?: Address[] }
    ): Promise<BuiltDispute | undefined> {
        const inputs = await this.readInputs(forkId, options?.expectedSlashes);
        if (!inputs) return undefined;
        return this.build(forkId, inputs);
    }

    /** Our signed `dispute`, ready to submit: only the submitted dispute is signed. */
    public async sign(
        dispute: DisputeStruct
    ): Promise<DisputeConfirmationStruct> {
        const signedDispute = await SignatureUtils.signDispute(
            dispute,
            this.stateManager.signer
        );
        return {
            signedDispute: {
                encodedDispute: signedDispute.encoded,
                signature: signedDispute.signature as BytesLike
            },
            signatures: []
        };
    }

    /**
     * The stored fraud proofs that add a participant of `forkId`'s tip to the
     * on-chain slash set, for sending alone after our dispute.
     */
    public async getUnappliedFraudProofs(
        forkId: ForkId
    ): Promise<FraudProofStruct[]> {
        const { participants, onChainSlashes } = await this.readSlashInputs(
            forkId,
            this.stateManager.stateProof.getNextBlockHeight(forkId) - 1
        );
        return this.selectFraudProofs(participants, new Set(onChainSlashes));
    }

    /**
     * Our unsigned dispute of `forkId` for an evidence comparison: reused
     * while the fork's inputs are unchanged (`fingerprintOf`).
     */
    private async getComparisonDispute(
        forkId: ForkId
    ): Promise<DisputeStruct | undefined> {
        const inputs = await this.readInputs(forkId);
        if (!inputs) return undefined;
        const fingerprint = fingerprintOf(inputs);
        const built = this.built.get(forkId);
        if (
            built?.fingerprint === fingerprint &&
            (await this.isReusable(built.dispute))
        )
            return built.dispute;
        const { dispute } = await this.build(forkId, inputs);
        this.built.set(forkId, { fingerprint, dispute });
        return dispute;
    }

    /**
     * Whether a built dispute still holds on chain. Posted auditing data stays
     * valid. An omission holds only while the chain still allows it: a moved
     * anchor or threshold set can take it back. Only the chain answers.
     */
    private async isReusable(dispute: DisputeStruct): Promise<boolean> {
        return (
            dispute.postedAuditingData ||
            (await this.stateManager.stateChannelManagerContract.isAuditingDataOmissionAllowed.staticCall(
                dispute
            ))
        );
    }

    private async hasMoreEvidence(
        forkId: ForkId,
        dispute: DisputeStruct
    ): Promise<boolean> {
        const ourDispute = await this.getComparisonDispute(forkId);
        if (!ourDispute) return false;

        this.logger.verbose("Constructed our own dispute for comparison", {
            ourDispute: LoggerUtils.getDisputeMetadata(ourDispute),
            theirDispute: LoggerUtils.getDisputeMetadata(dispute)
        });

        const isEvidenceAdded = !isEqual(
            await this.reduce([dispute]),
            await this.reduce([ourDispute, dispute])
        );
        this.logger.debug(`hasMoreEvidence=${isEvidenceAdded}`);
        return isEvidenceAdded;
    }

    /** The chain's reduction of `disputes`. */
    private async reduce(
        disputes: DisputeStruct[]
    ): Promise<ReduceOutputStructOutput> {
        try {
            return await this.stateManager.stateChannelManagerContract.reduce.staticCall(
                disputes
            );
        } catch (error) {
            const custom = tryDecodeCustomError(error);
            this.logger.error("Error during dispute reduction comparison", {
                errors: error,
                custom
            });
            throw error;
        }
    }

    /** The dispute's inputs; undefined while the fork's proof is not held or not provable. */
    private async readInputs(
        forkId: ForkId,
        expectedSlashes: Address[] = []
    ): Promise<DisputeInputs | undefined> {
        // the tip and its proof are read together, with no await between
        // them: one consistent view, the executed one (the proof through the
        // tip ends at the tip)
        const builtStateProof = this.stateManager.stateProof.getProof(
            forkId,
            ProofScope.Dispute
        );
        if (!builtStateProof) return undefined;
        const tip = this.stateManager.stateProof.getTip(forkId)!;
        const finalizedState =
            this.stateManager.stateProof.getFinalPoint(forkId)!.state;
        const latestBlockHeight = tip.block.height;
        const latestStateSnapshot = tip.snapshot;
        const latestStateMachineState = tip.state;
        const { participants, onChainSlashes: _onChainSlashes } =
            await this.readSlashInputs(forkId, latestBlockHeight);

        // a view behind the chain's anchor (a leaver whose exit snapshot
        // the remaining participants posted) is no dispute
        const onChainSnapshot =
            await this.stateManager.agreementManager.readChainSnapshot();
        if (
            onChainSnapshot.forkID === forkId &&
            onChainSnapshot.blockHeight > latestBlockHeight
        )
            return undefined;

        // Construction uses the local observation. The kill in the same
        // bundle lands `expectedSlashes` first.
        const slashedOnChain = new Set<Address>([
            ..._onChainSlashes,
            ...expectedSlashes
        ]);
        const fraudProofsToApply = await this.selectFraudProofs(
            participants,
            slashedOnChain
        );
        // Only participants of the latest state may be listed: a slash of
        // anyone else, e.g. a participant an ancestor fork already removed,
        // makes the dispute provably invalid (InvalidDisputeReason).
        const onChainSlashes = intersection(
            slashedOnChain,
            new Set<Address>(
                latestStateSnapshot.snapshotData.participants.map(
                    getChecksumAddress
                )
            )
        );

        // timeout: it links only at the height right after the proof's latest
        // block. A lower one names a height this node passed (block accepted
        // or later state installed) -> drop it. A higher one was stored after
        // a later block landed during construction -> keep it, not attached.
        const storedTimeout =
            this.stateManager.storage.timeout.getTimeout(forkId);
        const nextHeight = BigInt(latestBlockHeight + 1);
        if (storedTimeout && BigInt(storedTimeout.blockHeight) < nextHeight)
            this.stateManager.storage.timeout.removeTimeout(forkId);
        const timeoutStruct =
            storedTimeout && BigInt(storedTimeout.blockHeight) === nextHeight
                ? storedTimeout
                : this.getEmptyTimeoutStruct();

        // latestStateSnapshot proves its own inbound head -> naming anything
        // below it is objective fraud against ourselves
        const inboundHead =
            this.stateManager.storage.inboundMessages.headNotBehind(
                latestStateSnapshot.latestInboundMessageBlockHash,
                latestStateSnapshot.latestInboundMessageBlockHeight
            );

        return {
            builtStateProof,
            latestStateSnapshot,
            latestStateMachineState,
            finalizedState,
            fraudProofsToApply,
            onChainSlashes: Array.from(onChainSlashes),
            observedOnChainSlashes: Array.from(_onChainSlashes),
            timeout: timeoutStruct,
            selfRemoval: this.stateManager.storage.forceExit.getForceExit(),
            inboundHead,
            onChainSnapshot
        };
    }

    /**
     * The participant union of `forkId` at `tipHeight`, captured before the
     * chain read, and the chain's slash set: what fraud proofs are selected
     * against.
     */
    private async readSlashInputs(
        forkId: ForkId,
        tipHeight: number
    ): Promise<{ participants: Set<Address>; onChainSlashes: Address[] }> {
        const participants = new Set<Address>(
            this.stateManager.stateProof.getParticipantsUnion({
                forkId,
                height: tipHeight
            })
        );
        const onChainSlashes =
            await this.stateManager.stateChannelManagerContract.getOnChainSlashedParticipants(
                this.stateManager.channelId
            );
        return { participants, onChainSlashes };
    }

    /**
     * The stored proofs that slash a participant in `participants` not in
     * `slashed`; `slashed` grows by what they slash. A proof the chain no
     * longer judges makes no slash our dispute could list, so it is left out.
     */
    private async selectFraudProofs(
        participants: Set<Address>,
        slashed: Set<Address>
    ): Promise<FraudProofStruct[]> {
        const fraudProofsToApply: FraudProofStruct[] = [];
        for (const participant of participants) {
            // slashed on chain, or by a proof picked for another participant
            if (slashed.has(participant)) continue;
            for (const fraudProof of this.stateManager.storage.fraudProofs.getFraudProofsForParticipant(
                participant
            )) {
                // a forged-inbound proof the chain no longer judges -> try the next proof
                if (
                    Number(fraudProof.proofType) ===
                        toSolidityFraudProofType(
                            FraudProofType.ForgedInboundMessageBlock
                        ) &&
                    !(await this.stateManager.stateChannelManagerContract.isUncommittedInboundMessageBlock(
                        this.stateManager.channelId,
                        Codec.decode(
                            fraudProof.encodedProof,
                            FraudProofType.ForgedInboundMessageBlock
                        ).forgedInboundMessageBlock
                    ))
                )
                    continue;
                // a WrongGenesis proof the chain refuses now is dropped, not
                // kept for a later retry
                if (
                    Number(fraudProof.proofType) ===
                        toSolidityFraudProofType(FraudProofType.WrongGenesis) &&
                    !(await this.isWrongGenesisAccepted(fraudProof))
                ) {
                    this.stateManager.storage.fraudProofs.deleteFraudProof(
                        fraudProof
                    );
                    continue;
                }
                fraudProofsToApply.push(fraudProof);
                // one proof can slash several participants
                for (const address of fraudProof.slashes)
                    slashed.add(getChecksumAddress(String(address)));
                break;
            }
        }
        return fraudProofsToApply;
    }

    /**
     * Whether the chain accepts a WrongGenesis proof now: simulated before
     * it goes into a submission. The chain answers an invalid proof by
     * slashing the sender instead, so the proof is accepted only when the
     * simulated slash set then holds every address it names. A refused one
     * is dropped: its block stays rejected, and the block timeout covers a
     * block still missing.
     */
    private async isWrongGenesisAccepted(
        fraudProof: FraudProofStruct
    ): Promise<boolean> {
        const manager = this.stateManager.stateChannelManagerContract;
        let results: string[];
        try {
            results = await manager.multicall.staticCall([
                manager.interface.encodeFunctionData("applyFraudProofs", [
                    [fraudProof],
                    { channelId: this.stateManager.channelId }
                ]),
                manager.interface.encodeFunctionData(
                    "getOnChainSlashedParticipants",
                    [this.stateManager.channelId]
                )
            ]);
        } catch (error) {
            // anything but a known refusal of the proof is an internal failure
            const refusal = tryDecodeCustomError(error)?.name;
            if (
                refusal &&
                (STALE_FRAUD_PROOF_RACES.includes(refusal) ||
                    refusal === "RaceConditionDisputeKillPeriodNotExpired")
            )
                return false;
            throw error;
        }
        const [slashed] = manager.interface.decodeFunctionResult(
            "getOnChainSlashedParticipants",
            results[1]
        );
        const slashedSet = new Set(
            (slashed as string[]).map(getChecksumAddress)
        );
        return fraudProof.slashes.every((address) =>
            slashedSet.has(getChecksumAddress(String(address)))
        );
    }

    private async build(
        forkId: ForkId,
        {
            builtStateProof,
            latestStateSnapshot,
            latestStateMachineState,
            finalizedState,
            fraudProofsToApply,
            onChainSlashes,
            observedOnChainSlashes,
            timeout: timeoutStruct,
            selfRemoval,
            inboundHead,
            onChainSnapshot
        }: DisputeInputs
    ): Promise<BuiltDispute> {
        // the bound every auditor recomputes with
        const fullAuditingData = await this.buildAuditingData(
            forkId,
            builtStateProof,
            finalizedState,
            latestStateSnapshot,
            inboundHead.hash,
            onChainSnapshot
        );
        const toInput = (
            stateProof: StateProofStruct,
            auditingData: DisputeAuditingDataStruct
        ): DisputeInputStruct => ({
            channelId: this.stateManager.channelId,
            forkId: forkId,
            latestStateSnapshotHash: latestStateSnapshot.hash,
            stateProof,
            onChainSlashes,
            disputeAuditingDataHash: hash(
                Codec.encode(auditingData, Type.DisputeAuditingData)
            ),
            disputer: this.stateManager.signerAddress,
            timeout: timeoutStruct,
            selfRemoval: selfRemoval,
            requireExistingDisputeWindow: false,
            latestInboundMessageBlockHash: inboundHead.hash,
            lastInboundMessageBlockHeight: inboundHead.height
        });

        // An omitted-data dispute carries only its last milestone: auditors
        // need not hold the snapshots of earlier hops. Omission is judged on
        // the last milestone alone.
        const lastMilestoneAuditingData: DisputeAuditingDataStruct = {
            ...fullAuditingData,
            milestoneSnapshots: fullAuditingData.milestoneSnapshots.slice(-1)
        };
        const lastMilestoneInput = toInput(
            { milestones: builtStateProof.stateProof.milestones.slice(-1) },
            lastMilestoneAuditingData
        );
        const postedAuditingData =
            !(await this.stateManager.stateChannelManagerContract.isAuditingDataOmissionAllowed.staticCall(
                {
                    input: lastMilestoneInput,
                    outputSnapshotDataHash: ethers.ZeroHash,
                    postedAuditingData: false
                }
            ));
        const [disputeInput, auditingData] = postedAuditingData
            ? [
                  toInput(builtStateProof.stateProof, fullAuditingData),
                  fullAuditingData
              ]
            : [lastMilestoneInput, lastMilestoneAuditingData];

        disputeInput.requireExistingDisputeWindow =
            !(await this.stateManager.diamondStateMachine.localUtilityChecks.hasDisputeReason(
                disputeInput,
                auditingData.latestStateSnapshot
            ));
        let outputSnapshotData: SnapshotDataStruct;
        try {
            outputSnapshotData =
                await this.stateManager.diamondStateMachine.localDisputeExecutor.computeDisputeOutputSnapshotData.staticCall(
                    disputeInput,
                    auditingData.latestStateSnapshot,
                    latestStateMachineState,
                    auditingData.inboundMessageBlocks
                );
        } catch (error) {
            const custom = tryDecodeCustomError(error);
            this.logger.error("Error computing dispute output snapshot data", {
                forkId,
                channelId: this.stateManager.channelId,
                disputeInput: LoggerUtils.getDisputeInputMetadata(disputeInput),
                auditingData: LoggerUtils.getAuditingMetadata(auditingData),
                custom,
                error
            });

            throw error;
        }

        const dispute: DisputeStruct = {
            input: disputeInput,
            outputSnapshotDataHash: hash(
                Codec.encode(outputSnapshotData, Type.SnapshotData)
            ),
            postedAuditingData
        };

        // ****** TODO - run auditing as a sanity check *******

        // TODO - Dispute model (like block), so it's easy doing operations on it

        this.logger.debug("CONSTRUCTED DISPUTE:", {
            dispute: LoggerUtils.getDisputeMetadata(dispute),
            auditingData: LoggerUtils.getAuditingMetadata(auditingData)
        });
        return {
            dispute,
            auditingData,
            fraudProofsToApply,
            observedOnChainSlashes
        };
    }

    /**
     * The auditing data of our own proof: the walk evidence, the latest
     * state, the state of the proof's final point, the inbound run, and the
     * outbound run above the on-chain anchor. Missing local data throws: this
     * peer holds what it signed.
     */
    private async buildAuditingData(
        forkId: ForkId,
        built: BuiltStateProof,
        latestFinalizedStateStateMachineState: BytesLike,
        latestStateSnapshot: StateSnapshot,
        disputeLatestInboundMessageBlockHash: Hash,
        /** read with the inputs: a later anchor only shortens the run */
        onChainSnapshot: StateSnapshot
    ): Promise<DisputeAuditingDataStruct> {
        const inboundMessageBlocks =
            await this.stateManager.eventSyncService.loadSynchronizedInboundRun(
                disputeLatestInboundMessageBlockHash,
                latestStateSnapshot.snapshotData
                    .latestInboundMessageBlockHash as Hash,
                latestStateSnapshot.timestamp,
                this.stateManager.channelId
            );
        if (!inboundMessageBlocks)
            throw new Error(
                "buildAuditingData - the inbound run is unavailable after event recovery"
            );
        // only the run above the chain's anchor serves a later snapshot post;
        // the anchor only moves forward, so this run keeps covering it.
        // An anchor at or above the latest head leaves nothing to carry.
        const outboundMessageBlocks =
            onChainSnapshot.latestOutboundMessageBlockHeight >=
            latestStateSnapshot.latestOutboundMessageBlockHeight
                ? []
                : this.stateManager.storage.outboundMessages.getMessageBlocksInRange(
                      {
                          upperBlockHash:
                              latestStateSnapshot.latestOutboundMessageBlockHash,
                          lowerBlockHash:
                              onChainSnapshot.latestOutboundMessageBlockHash
                      }
                  );

        const auditingData: DisputeAuditingDataStruct = {
            genesisStateSnapshotData: built.evidence.genesisStateSnapshotData,
            latestStateSnapshot: latestStateSnapshot.toStruct(),
            latestFinalizedStateStateMachineState,
            milestoneSnapshots: built.evidence.milestoneSnapshots,
            inboundMessageBlocks,
            outboundMessageBlocks
        };
        this.logger.verbose("Constructed auditing data for dispute", {
            forkId,
            channelId: this.stateManager.channelId,
            auditingData: LoggerUtils.getAuditingMetadata(auditingData)
        });
        return auditingData;
    }

    /** The empty timeout input of a dispute that claims no timeout. */
    private getEmptyTimeoutStruct(): TimeoutStruct {
        return {
            participant: ethers.ZeroAddress,
            blockHeight: 0,
            minTimeStamp: 0,
            isForced: false,
            previousBlockProducer: ethers.ZeroAddress,
            previousBlockProducerPostedCalldata: false,
            participantSignatureOnPreviousBlock: "0x"
        };
    }
}
