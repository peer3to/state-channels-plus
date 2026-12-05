import ADiamondStateMachine from "../ADiamondStateMachine";
import AgreementManager from "../agreementManager";
import { StateSnapshot } from "../models";
import {
    Address,
    BlockHeight,
    Bytes,
    ChannelId,
    ForkId,
    Hash
} from "../types/types";
import type EventSyncService from "@/stateManager/eventSync/EventSyncService";
import type StateProofModule from "@/stateProof/StateProofModule";
import type {
    BuiltStateProof,
    ReceivedProofPorts,
    StatePoint
} from "@/stateProof/types";
import Storage from "@/storage";
import {
    DisputeFraudProofType,
    FraudProofType,
    toSolidityDisputeFraudProofType,
    toSolidityFraudProofType
} from "@/types/sol-enums";
import {
    hash,
    intersection,
    Codec,
    Type,
    SignatureUtils,
    difference,
    getChecksumAddress,
    Logger,
    tryDecodeCustomError
} from "@/utils";
import { errorMessage } from "@/utils/errorMessage";
import { preferLocal } from "@/utils/localDiamond";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { memoizeRead } from "@/utils/memoizeRead";
import { StateChannelManagerInterface } from "@typechain-types";
import {
    SnapshotDataStruct,
    StateSnapshotStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import {
    DisputeConfirmationStruct,
    DisputeStruct,
    DisputeAuditingDataStruct,
    DisputeInputStruct,
    TimeoutStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import { ConflictingFinalHistoriesProofStruct } from "@typechain-types/contracts/V1/types/FraudProofTypes";
import { FraudProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";
import { ethers, BytesLike } from "ethers";
import { isEqual } from "lodash";

export type ConstructDisputeResult = {
    dispute: DisputeStruct;
    disputeConfirmation: DisputeConfirmationStruct;
    auditingData: DisputeAuditingDataStruct;
    fraudProofsToApply: FraudProofStruct[];
    observedOnChainSlashes: Address[];
};

/** What a dispute is built from; equal inputs build an equal dispute. */
type DisputeInputs = {
    latestBlockHeight: number;
    latestStateSnapshot: StateSnapshot;
    latestStateMachineState: BytesLike;
    fraudProofsToApply: FraudProofStruct[];
    onChainSlashes: Address[];
    observedOnChainSlashes: Address[];
    timeout: TimeoutStruct;
    selfRemoval: boolean;
    inboundHead: { hash: Hash; height: number };
};

/** The kills a conflicting-final-histories proof can carry. */
const FINAL_HISTORY_KILL_TYPES = [
    DisputeFraudProofType.DisputeConflictsWithFinalState,
    DisputeFraudProofType.DisputeFinalPointRegression
] as const;

/** The size the chain's upload cap measures: the signed encoded dispute. */
function encodedDisputeBytesOf({
    disputeConfirmation
}: ConstructDisputeResult): bigint {
    return BigInt(
        ethers.dataLength(disputeConfirmation.signedDispute.encodedDispute)
    );
}

/**
 * `input` and `auditingData` with the state proof cut to its last milestone,
 * and the auditing data commitment recomputed over the cut data. The chain
 * walks that milestone as one hop from its start.
 */
function keepLastMilestone(
    input: DisputeInputStruct,
    auditingData: DisputeAuditingDataStruct
): { input: DisputeInputStruct; auditingData: DisputeAuditingDataStruct } {
    const cutAuditingData: DisputeAuditingDataStruct = {
        ...auditingData,
        milestoneSnapshots: auditingData.milestoneSnapshots.slice(-1)
    };
    return {
        input: {
            ...input,
            stateProof: { milestones: input.stateProof.milestones.slice(-1) },
            disputeAuditingDataHash: hash(
                Codec.encode(cutAuditingData, Type.DisputeAuditingData)
            )
        },
        auditingData: cutAuditingData
    };
}

/** The empty timeout input of a dispute that claims no timeout. */
export function getEmptyTimeoutStruct(): TimeoutStruct {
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

/**
 * Builds this peer's dispute of a fork and decides whether it adds evidence to
 * another peer's dispute. The inputs are its fingerprint: while a fork's
 * inputs are unchanged, the dispute built from them is reused, unless it
 * omits its auditing data and the chain no longer allows that.
 */
function fingerprintOf(inputs: DisputeInputs): string {
    return ethers.id(
        JSON.stringify(inputs, (_key, value: unknown) =>
            typeof value === "bigint" ? value.toString() : value
        )
    );
}

export default class DisputeBuilder {
    private readonly built = new Map<
        ForkId,
        { fingerprint: string; result: ConstructDisputeResult }
    >();
    // per disputed fork, whether our dispute adds evidence to the first
    // audited one
    private readonly evidenceChecks = new Map<ForkId, Promise<boolean>>();
    // The manager's getMaxDisputeUploadBytes (a deploy parameter), read on the
    // first construction. A failed read is retried on the next construction.
    private readonly readMaxDisputeUploadBytes = memoizeRead(() =>
        this.stateChannelManagerContract.getMaxDisputeUploadBytes()
    );
    // the rebuilt conflicting-final-histories proofs on one chain snapshot
    private finalHistoryRebuilds?: {
        chainSnapshotHash: Hash;
        // stored proof's encoded proof -> its rebuild there (undefined: not accepted or too large)
        results: Map<
            string,
            Promise<ConflictingFinalHistoriesProofStruct | undefined>
        >;
    };

    constructor(
        public channelId: ChannelId,
        private readonly signer: ethers.Signer,
        private readonly signerAddress: Address,
        private readonly agreementManager: AgreementManager,
        private readonly stateProofModule: StateProofModule,
        private readonly stateChannelManagerContract: StateChannelManagerInterface,
        private readonly storage: Storage,
        private readonly diamondStateMachine: ADiamondStateMachine,
        private readonly eventSyncService: EventSyncService,
        private readonly logger: Logger,
        // DisputeValidationService.proveConflictingFinalHistories (built after this builder)
        private readonly proveConflictingFinalHistories: ReceivedProofPorts["proveConflictingFinalHistories"]
    ) {}

    /**
     * Whether this node should add its own dispute to the window of `forkId`.
     * A node that already disputed the fork has committed its evidence. A
     * leaving node (the force-exit flag) answers yes at once, without a
     * comparison: any dispute makes it submit its self-removal dispute.
     * Otherwise the comparison runs once per disputed fork: reduction merges evidence
     * monotonically, so a dispute of ours that adds nothing to the first audited
     * dispute adds nothing once more disputes land. That holds only while the
     * compared dispute stays in the window, so a kill drops the cached answer
     * (clearCache). Concurrent audits share the in-flight comparison; a
     * failed one is not kept, and a positive answer stays positive so a failed
     * upload is retried by the next audit.
     */
    public canAddEvidence(
        forkId: ForkId,
        dispute: DisputeStruct,
        latestStateProof?: Promise<BuiltStateProof | undefined>
    ): Promise<boolean> {
        if (this.storage.disputes.didIDispute(forkId))
            return Promise.resolve(false);
        if (this.storage.forceExit.getForceExit()) return Promise.resolve(true);
        let check = this.evidenceChecks.get(forkId);
        if (!check) {
            const forget = () => {
                if (this.evidenceChecks.get(forkId) === check)
                    this.evidenceChecks.delete(forkId);
            };
            check = this.hasMoreEvidence(
                forkId,
                dispute,
                latestStateProof
            ).catch((error: unknown) => {
                forget();
                throw error;
            });
            this.evidenceChecks.set(forkId, check);
        }
        return check;
    }

    /** Drops the fork's evidence comparison and built dispute: after a kill (the compared dispute may be gone) or the fork's committed reduced result. */
    public clearCache(forkId: ForkId): void {
        this.evidenceChecks.delete(forkId);
        this.built.delete(forkId);
    }

    /** The chain's dispute upload cap (`getMaxDisputeUploadBytes`, a deploy parameter), read once. */
    public getMaxDisputeUploadBytes(): Promise<bigint> {
        return this.readMaxDisputeUploadBytes();
    }

    /**
     * This peer's dispute of `forkId` from its active view: the proof
     * through its latest block (a dispute replay never moves it).
     * `latestStateProof` is used when it still reaches the latest block.
     * undefined when the latest block is below the anchor (this view is
     * behind the chain) or the replay of a synced run is not finished, or
     * when no valid dispute fits the upload cap. `withoutFraudProofs` leaves
     * every stored fraud proof and its slashes out (they were not sent).
     * `chainSlashes` is the chain's slash set, read after fraud proofs were
     * sent alone; the dispute lists it instead of the local diamond's set.
     */
    public async constructDispute(
        forkId: ForkId,
        options?: {
            latestStateProof?: Promise<BuiltStateProof | undefined>;
            withoutFraudProofs?: boolean;
            chainSlashes?: Address[];
        }
    ): Promise<ConstructDisputeResult | undefined> {
        const sources = {
            withoutFraudProofs: options?.withoutFraudProofs ?? false,
            chainSlashes: options?.chainSlashes
        };
        const inputs = await this.readInputs(forkId, sources);
        const built = this.built.get(forkId);
        if (
            built?.fingerprint === fingerprintOf(inputs) &&
            (await this.isReusable(built.result))
        )
            return built.result;
        const latestStateProof = await options?.latestStateProof;
        const builtStateProof =
            latestStateProof?.blockHeight === inputs.latestBlockHeight
                ? latestStateProof
                : await this.stateProofModule.tryBuildStateProof(forkId);
        if (!builtStateProof) return undefined;
        // evidence stored while the proof was built goes in too
        const latest = await this.readInputs(forkId, sources);
        // a block that landed meanwhile needs its own proof
        if (latest.latestBlockHeight !== builtStateProof.blockHeight)
            return this.constructDispute(forkId, options);
        const result = await this.fitUploadCap(
            forkId,
            latest,
            await this.build(forkId, latest, builtStateProof),
            sources
        );
        if (!result) return undefined;
        this.built.set(forkId, { fingerprint: fingerprintOf(latest), result });
        return result;
    }

    /**
     * The auditing data this peer builds for a dispute input: its proof
     * through the input's latest state, bounded by the input's inbound head.
     */
    public async reconstructAuditingData(
        input: DisputeInputStruct
    ): Promise<DisputeAuditingDataStruct> {
        const forkId = String(input.forkId) as ForkId;
        const latestStateSnapshot =
            this.storage.stateSnapshots.getStateSnapshotByHash(
                String(input.latestStateSnapshotHash) as Hash
            );
        if (!latestStateSnapshot)
            throw new Error(
                `reconstructAuditingData - no stored snapshot ${input.latestStateSnapshotHash}`
            );
        // the genesis has the empty proof
        const built = await this.stateProofModule.buildStateProof(
            forkId,
            latestStateSnapshot.isGenesis ? -1 : latestStateSnapshot.blockHeight
        );
        return this.buildAuditingData(
            forkId,
            built,
            latestStateSnapshot,
            String(input.latestInboundMessageBlockHash) as Hash
        );
    }

    /**
     * `built` when its encoded dispute fits the chain's upload cap. Otherwise
     * the largest valid dispute under the cap: the dispute at the highest
     * lower height that fits. A dispute below the highest block this peer
     * signed is killable (`DisputeNotLatestState`), so no height below that
     * block is tried, nor any height at or below a block this peer does not
     * hold, nor any height at or below one whose proof needs such a block.
     * Undefined when none fits. `sources` as in `constructDispute`.
     */
    private async fitUploadCap(
        forkId: ForkId,
        inputs: DisputeInputs,
        built: ConstructDisputeResult,
        sources: { withoutFraudProofs: boolean; chainSlashes?: Address[] }
    ): Promise<ConstructDisputeResult | undefined> {
        const maxDisputeUploadBytes = await this.readMaxDisputeUploadBytes();
        const encodedDisputeBytes = encodedDisputeBytesOf(built);
        if (encodedDisputeBytes <= maxDisputeUploadBytes) return built;
        const ownLatestSigned =
            this.agreementManager.getLatestSignedBlockByParticipant(
                forkId,
                this.signerAddress
            );
        const lowestHeight = ownLatestSigned?.block.height ?? 0;
        // only the states at the final point and the head are held: the
        // open tail is replayed once for the lower heights
        const held = await this.stateProofModule.getHeldHistory(forkId);
        const openTail =
            (held && (await this.stateProofModule.replayOpenTail(held))) ?? [];
        for (
            let height = inputs.latestBlockHeight - 1;
            height >= lowestHeight;
            height--
        ) {
            // below the final point: neither this state nor a lower one is held
            if (!this.readStateAt(forkId, height, openTail)) break;
            // read before the proof is built: a final point that moves
            // meanwhile prunes this height
            const cutInputs = await this.readInputs(forkId, {
                latestBlockHeight: height,
                replayed: openTail,
                ...sources
            });
            const builtStateProof =
                await this.stateProofModule.tryBuildStateProof(forkId, height, {
                    heldTailOnly: true
                });
            // below the anchor, or a block of the run this height's proof
            // needs is not held (pruned): no lower height proves anything
            if (!builtStateProof) break;
            const cut = await this.build(forkId, cutInputs, builtStateProof);
            const cutEncodedDisputeBytes = encodedDisputeBytesOf(cut);
            if (cutEncodedDisputeBytes > maxDisputeUploadBytes) continue;
            this.logger.warn(
                "Dispute above the upload cap: cut to the largest dispute that fits",
                LoggerUtils.getDisputeUploadCapMetadata({
                    forkId,
                    maxDisputeUploadBytes,
                    latestBlockHeight: inputs.latestBlockHeight,
                    encodedDisputeBytes,
                    cutBlockHeight: height,
                    cutEncodedDisputeBytes
                })
            );
            return cut;
        }
        this.logger.error(
            "No valid dispute fits the upload cap: no dispute is built",
            LoggerUtils.getDisputeUploadCapMetadata({
                forkId,
                maxDisputeUploadBytes,
                latestBlockHeight: inputs.latestBlockHeight,
                encodedDisputeBytes,
                lowestHeight
            })
        );
        return undefined;
    }

    /**
     * Whether a built dispute still holds on chain. Posted auditing data stays
     * valid. An omission holds only while the chain still allows it: a moved
     * anchor or threshold set can take it back. Only the chain answers: a
     * lagging mirror cannot confirm an omission.
     */
    private async isReusable({
        dispute
    }: ConstructDisputeResult): Promise<boolean> {
        return (
            dispute.postedAuditingData ||
            (await this.stateChannelManagerContract.isAuditingDataOmissionAllowed.staticCall(
                dispute
            ))
        );
    }

    private async hasMoreEvidence(
        forkId: ForkId,
        dispute: DisputeStruct,
        latestStateProof?: Promise<BuiltStateProof | undefined>
    ): Promise<boolean> {
        const ourDispute = (
            await this.constructDispute(forkId, { latestStateProof })
        )?.dispute;
        if (!ourDispute) return false;

        this.logger.verbose("Constructed our own dispute for comparison", {
            ourDispute: LoggerUtils.getDisputeMetadata(ourDispute),
            theirDispute: LoggerUtils.getDisputeMetadata(dispute)
        });

        let isEvidenceAdded;
        try {
            // Compare reduced disputes to see if we have more evidence
            const singleDisputeReduction =
                await this.diamondStateMachine.localDiamondContract.reduce.staticCall(
                    [dispute]
                );
            const combinedDisputeReduction =
                await this.diamondStateMachine.localDiamondContract.reduce.staticCall(
                    [ourDispute, dispute]
                );
            isEvidenceAdded = !isEqual(
                singleDisputeReduction,
                combinedDisputeReduction
            );
        } catch (error) {
            const custom = tryDecodeCustomError(error);
            this.logger.error("Error during dispute reduction comparison", {
                errors: error,
                custom
            });
            throw error;
        }
        this.logger.debug(`hasMoreEvidence=${isEvidenceAdded}`);
        return isEvidenceAdded;
    }

    /**
     * The inputs at `latestBlockHeight`, by default this peer's latest block;
     * the state there is held, or one of the `replayed` points. With
     * `withoutFraudProofs` no stored fraud proof is read. The on-chain
     * slashes are `chainSlashes` when given, else the local diamond's.
     */
    private async readInputs(
        forkId: ForkId,
        {
            latestBlockHeight = this.stateProofModule.nextHeight(forkId) - 1,
            replayed = [],
            withoutFraudProofs = false,
            chainSlashes
        }: {
            latestBlockHeight?: number;
            replayed?: StatePoint[];
            withoutFraudProofs?: boolean;
            chainSlashes?: Address[];
        } = {}
    ): Promise<DisputeInputs> {
        // read with the snapshot: a later head prunes it
        const latestStateMachineState = this.readStateAt(
            forkId,
            latestBlockHeight,
            replayed
        );
        const [latestStateSnapshot, _onChainSlashes, _participants] =
            await Promise.all([
                this.stateProofModule.snapshotAt({
                    forkId,
                    height: latestBlockHeight
                }),
                chainSlashes ??
                    this.diamondStateMachine.localDiamondContract.getOnChainSlashedParticipants(
                        this.channelId
                    ),
                this.stateProofModule.getParticipantsUnion({
                    forkId,
                    height: latestBlockHeight
                })
            ]).catch((error) => {
                this.logger.error(
                    "Error constructing dispute - failed to get inputData",
                    {
                        forkId,
                        channelId: this.channelId,
                        latestBlockHeight,
                        error: errorMessage(error)
                    }
                );
                throw error;
            });

        // Construction uses the local observation, or the chain's set read
        // after fraud proofs were sent alone. A refused conditional upload
        // recovers missing chain slashes before normal reconstruction. A kill
        // in the same multicall adds none: the chain admits a subset of its
        // slashes.
        const slashedOnChain = new Set<Address>(_onChainSlashes);
        const participants = new Set<Address>(_participants);

        //sanity check
        if (!latestStateSnapshot) {
            throw new Error("createDispute - missing state snapshot");
        }

        if (!latestStateMachineState) {
            throw new Error(
                "createDispute - missing state machine state in storage for hash: " +
                    latestStateSnapshot.stateMachineStateHash
            );
        }

        // sanity/race condition check
        if (
            latestStateSnapshot.stateMachineStateHash !==
            hash(latestStateMachineState)
        ) {
            throw new Error(
                "createDispute - latestStateSnapshot.stateMachineStateHash !== hash(latestStateMachineState)"
            );
        }

        const fraudProofsToApply: FraudProofStruct[] = [];
        // read once, and only when a WrongGenesis or conflicting-final-histories proof is stored
        let chainSnapshot: StateSnapshotStruct | undefined;
        for (const participant of withoutFraudProofs
            ? []
            : difference(participants, slashedOnChain)) {
            // a proof that slashes a set already covers this participant
            if (slashedOnChain.has(participant)) continue;
            for (const storedProof of this.storage.fraudProofs.getFraudProofsForParticipant(
                participant
            )) {
                let fraudProof = storedProof;
                // a forged-inbound proof the chain no longer judges reverts the whole multicall -> try the next proof
                if (
                    Number(fraudProof.proofType) ===
                        toSolidityFraudProofType(
                            FraudProofType.ForgedInboundMessageBlock
                        ) &&
                    !(await this.stateChannelManagerContract.isUncommittedInboundMessageBlock(
                        this.channelId,
                        Codec.decode(
                            fraudProof.encodedProof,
                            FraudProofType.ForgedInboundMessageBlock
                        ).forgedInboundMessageBlock
                    ))
                )
                    continue;
                // a WrongGenesis proof the chain no longer judges (its fork past genesis) reverts the multicall too
                if (
                    Number(fraudProof.proofType) ===
                    toSolidityFraudProofType(FraudProofType.WrongGenesis)
                ) {
                    chainSnapshot ??=
                        await this.stateChannelManagerContract.getStateSnapshot(
                            this.channelId
                        );
                    const invalidBlock = Codec.decode(
                        Codec.decode(
                            fraudProof.encodedProof,
                            FraudProofType.WrongGenesis
                        ).invalidBlock.encodedBlock,
                        Type.Block
                    );
                    if (
                        await this.diamondStateMachine.isForkPastGenesis(
                            chainSnapshot,
                            String(invalidBlock.transaction.header.forkId)
                        )
                    )
                        continue;
                }
                // a conflicting-final-histories proof walks both histories
                // from the chain snapshot it was built on: on another it
                // reverts the whole multicall, so it is built again on the
                // current one (left out when the chain no longer accepts it
                // there); it slashes its whole set
                if (
                    Number(fraudProof.proofType) ===
                    toSolidityFraudProofType(
                        FraudProofType.ConflictingFinalHistories
                    )
                ) {
                    let proof = Codec.decode(
                        fraudProof.encodedProof,
                        FraudProofType.ConflictingFinalHistories
                    );
                    chainSnapshot ??=
                        await this.stateChannelManagerContract.getStateSnapshot(
                            this.channelId
                        );
                    const chainSnapshotHash =
                        StateSnapshot.from(chainSnapshot).hash;
                    if (chainSnapshotHash !== proof.anchorSnapshotHash) {
                        const rebuilt = await this.rebuildFinalHistoriesProof(
                            storedProof,
                            proof,
                            chainSnapshotHash
                        );
                        if (!rebuilt) continue;
                        proof = rebuilt;
                        fraudProof = {
                            proofType: fraudProof.proofType,
                            participant: getChecksumAddress(
                                String(rebuilt.slashes[0])
                            ),
                            encodedProof: Codec.encode(
                                rebuilt,
                                FraudProofType.ConflictingFinalHistories
                            )
                        };
                    }
                    const slashes = proof.slashes.map((slash) =>
                        getChecksumAddress(String(slash))
                    );
                    // the chain's set on a new snapshot can leave out the
                    // participant the proof is stored under -> its next proof
                    if (!slashes.includes(getChecksumAddress(participant)))
                        continue;
                    for (const slash of slashes) slashedOnChain.add(slash);
                }
                fraudProofsToApply.push(fraudProof);
                slashedOnChain.add(participant);
                break;
            }
        }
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
        const storedTimeout = this.storage.timeout.getTimeout(forkId);
        const nextHeight = BigInt(latestBlockHeight + 1);
        if (storedTimeout && BigInt(storedTimeout.blockHeight) < nextHeight)
            this.storage.timeout.removeTimeout(forkId);
        const timeoutStruct =
            storedTimeout && BigInt(storedTimeout.blockHeight) === nextHeight
                ? storedTimeout
                : getEmptyTimeoutStruct();

        // latestStateSnapshot proves its own inbound head -> naming anything
        // below it is objective fraud against ourselves
        const inboundHead = this.storage.inboundMessages.headNotBehind(
            latestStateSnapshot.latestInboundMessageBlockHash,
            latestStateSnapshot.latestInboundMessageBlockHeight
        );

        return {
            latestBlockHeight,
            latestStateSnapshot,
            latestStateMachineState,
            fraudProofsToApply,
            onChainSlashes: Array.from(onChainSlashes),
            observedOnChainSlashes: Array.from(_onChainSlashes),
            timeout: timeoutStruct,
            selfRemoval: this.storage.forceExit.getForceExit(),
            inboundHead
        };
    }

    /**
     * `proof`, built on an earlier chain snapshot, built again on the chain
     * snapshot `chainSnapshotHash` from its history and its kill
     * (`proveConflictingFinalHistories`). Undefined, logged, when the chain
     * does not accept it there (the walk of the history or of the kill's
     * final history from that snapshot fails, or the kill no longer holds)
     * or it no longer fits one transaction. Judged once per stored proof and
     * chain snapshot: the results of the current snapshot only are kept. The
     * stored proof is kept unchanged.
     */
    private rebuildFinalHistoriesProof(
        storedProof: FraudProofStruct,
        proof: ConflictingFinalHistoriesProofStruct,
        chainSnapshotHash: Hash
    ): Promise<ConflictingFinalHistoriesProofStruct | undefined> {
        if (this.finalHistoryRebuilds?.chainSnapshotHash !== chainSnapshotHash)
            this.finalHistoryRebuilds = {
                chainSnapshotHash,
                results: new Map()
            };
        const { results } = this.finalHistoryRebuilds;
        const encodedProof = String(storedProof.encodedProof);
        let result = results.get(encodedProof);
        if (!result) {
            // a failed chain read is not kept: the next build judges again
            result = this.proveFinalHistoriesAgain(proof).catch(
                (error: unknown) => {
                    results.delete(encodedProof);
                    throw error;
                }
            );
            results.set(encodedProof, result);
        }
        return result;
    }

    /** `rebuildFinalHistoriesProof` without its memo. */
    private async proveFinalHistoriesAgain(
        proof: ConflictingFinalHistoriesProofStruct
    ): Promise<ConflictingFinalHistoriesProofStruct | undefined> {
        const slashes = proof.slashes.map((slash) =>
            getChecksumAddress(String(slash))
        );
        const killType = FINAL_HISTORY_KILL_TYPES.find(
            (type) =>
                toSolidityDisputeFraudProofType(type) === Number(proof.killType)
        );
        // this node builds the proof only from the two final-history kills
        if (killType === undefined)
            throw new Error(
                `rebuildFinalHistoriesProof - a stored conflicting-final-histories proof carries kill type ${proof.killType}`
            );
        const rebuilt = await this.proveConflictingFinalHistories(
            String(proof.history.forkId),
            proof.history.stateProof,
            {
                genesisStateSnapshotData:
                    proof.history.genesisStateSnapshotData,
                milestoneSnapshots: proof.history.milestoneSnapshots
            },
            [{ slashes, killType, encodedKill: proof.encodedKill }]
        );
        if (!rebuilt) {
            this.logger.warn(
                "dispute: a conflicting-final-histories proof built on an earlier chain snapshot is not accepted on the current one, or no longer fits one transaction: it is left out",
                {
                    forkId: String(proof.history.forkId),
                    channelId: this.channelId,
                    ...LoggerUtils.getSlashSetMetadata(slashes)
                }
            );
            return undefined;
        }
        this.logger.info(
            "dispute: a conflicting-final-histories proof built again on the current chain snapshot",
            {
                forkId: String(proof.history.forkId),
                channelId: this.channelId,
                ...LoggerUtils.getSlashSetMetadata(
                    rebuilt.slashes.map((slash) =>
                        getChecksumAddress(String(slash))
                    )
                )
            }
        );
        return rebuilt;
    }

    /** The state after the block at `height` (-1: at the fork genesis), when held or one of the `replayed` points. */
    private readStateAt(
        forkId: ForkId,
        height: BlockHeight,
        replayed: StatePoint[] = []
    ): Bytes | undefined {
        const snapshot = this.stateProofModule.snapshotAt({ forkId, height });
        return (
            snapshot &&
            (this.storage.stateMachineStates.getStateMachineState(
                snapshot.stateMachineStateHash
            ) ??
                replayed.find((point) => point.snapshot.hash === snapshot.hash)
                    ?.encodedState)
        );
    }

    private async build(
        forkId: ForkId,
        {
            latestStateSnapshot,
            latestStateMachineState,
            fraudProofsToApply,
            onChainSlashes,
            observedOnChainSlashes,
            timeout: timeoutStruct,
            selfRemoval,
            inboundHead
        }: DisputeInputs,
        builtStateProof: BuiltStateProof
    ): Promise<ConstructDisputeResult> {
        // the bound every auditor recomputes with
        const auditingData = await this.buildAuditingData(
            forkId,
            builtStateProof,
            latestStateSnapshot,
            inboundHead.hash
        );
        const stateProof = builtStateProof.stateProof;

        const disputeAuditingDataHash = hash(
            Codec.encode(auditingData, Type.DisputeAuditingData)
        );

        // disputer
        const disputer = this.signerAddress;

        const disputeInput: DisputeInputStruct = {
            channelId: this.channelId,
            forkId: forkId,
            latestStateSnapshotHash: latestStateSnapshot.hash,
            stateProof: stateProof,
            onChainSlashes,
            disputeAuditingDataHash: disputeAuditingDataHash,
            disputer: disputer,
            timeout: timeoutStruct,
            selfRemoval: selfRemoval,
            requireExistingDisputeWindow: false,
            latestInboundMessageBlockHash: inboundHead.hash,
            lastInboundMessageBlockHeight: inboundHead.height
        };
        disputeInput.requireExistingDisputeWindow =
            !(await this.diamondStateMachine.localDiamondContract.hasDisputeReason(
                disputeInput,
                auditingData.latestStateSnapshot
            ));
        let outputSnapshotData: SnapshotDataStruct;
        try {
            outputSnapshotData =
                await this.diamondStateMachine.localDiamondContract.computeDisputeOutputSnapshotData.staticCall(
                    disputeInput,
                    auditingData.latestStateSnapshot,
                    latestStateMachineState,
                    auditingData.inboundMessageBlocks
                );
        } catch (error) {
            const custom = tryDecodeCustomError(error);
            this.logger.error("Error computing dispute output snapshot data", {
                forkId,
                channelId: this.channelId,
                disputeInput: LoggerUtils.getDisputeInputMetadata(disputeInput),
                auditingData: LoggerUtils.getAuditingMetadata(auditingData),
                custom,
                error
            });

            throw error;
        }

        const outputSnapshotDataHash = hash(
            Codec.encode(outputSnapshotData, Type.SnapshotData)
        );

        const draftDispute: DisputeStruct = {
            input: disputeInput,
            outputSnapshotDataHash: outputSnapshotDataHash,
            postedAuditingData: false
        };

        // Posting the auditing data is never wrong, only costlier, so a local
        // "must post" posts it without asking the chain. A local "may omit"
        // leaves it out, which is slashable if the lagging mirror was wrong, so
        // the chain confirms that answer.
        const isOmissionAllowed = await preferLocal(
            () =>
                this.diamondStateMachine.localDiamondContract.isAuditingDataOmissionAllowed.staticCall(
                    draftDispute
                ),
            () =>
                this.stateChannelManagerContract.isAuditingDataOmissionAllowed.staticCall(
                    draftDispute
                ),
            (isAllowed) => !isAllowed
        );
        // a dispute that omits its auditing data carries only its last
        // milestone: the omission is decided by that milestone alone
        const postedAuditingData = !isOmissionAllowed;
        const uploaded = postedAuditingData
            ? { input: disputeInput, auditingData }
            : keepLastMilestone(disputeInput, auditingData);

        const dispute: DisputeStruct = {
            ...draftDispute,
            input: uploaded.input,
            postedAuditingData
        };

        // ****** TODO - run auditing as a sanity check *******

        // TODO - Dispute model (like block), so it's easy doing operations on it

        const signedDispute = await SignatureUtils.signDispute(
            dispute,
            this.signer
        );
        const disputeConfirmation: DisputeConfirmationStruct = {
            signedDispute: {
                encodedDispute: signedDispute.encoded,
                signature: signedDispute.signature as BytesLike
            },
            signatures: []
        };
        this.logger.debug("CONSTRUCTED DISPUTE:", {
            dispute: LoggerUtils.getDisputeMetadata(dispute),
            auditingData: LoggerUtils.getAuditingMetadata(uploaded.auditingData)
        });
        return {
            dispute,
            disputeConfirmation,
            auditingData: uploaded.auditingData,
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
        latestStateSnapshot: StateSnapshot,
        disputeLatestInboundMessageBlockHash: Hash
    ): Promise<DisputeAuditingDataStruct> {
        const latestFinalizedStateStateMachineState =
            built.encodedFinalizedState ??
            this.storage.stateMachineStates.getStateMachineState(
                built.finalizedSnapshot.stateMachineStateHash
            );
        if (!latestFinalizedStateStateMachineState)
            throw new Error(
                `buildAuditingData - missing the state of the finalized snapshot ${built.finalizedSnapshot.hash}`
            );
        const inboundMessageBlocks =
            await this.eventSyncService.loadSynchronizedInboundRun(
                disputeLatestInboundMessageBlockHash,
                latestStateSnapshot.snapshotData
                    .latestInboundMessageBlockHash as Hash,
                latestStateSnapshot.timestamp,
                this.channelId
            );
        if (!inboundMessageBlocks)
            throw new Error(
                "buildAuditingData - the inbound run is unavailable after event recovery"
            );
        // only the run above the chain's anchor serves a later snapshot post;
        // the anchor only moves forward, so this run keeps covering it.
        // An anchor at or above the latest head leaves nothing to carry.
        const onChainSnapshot = StateSnapshot.from(
            await this.stateChannelManagerContract.getStateSnapshot(
                this.channelId
            )
        );
        const outboundMessageBlocks =
            onChainSnapshot.latestOutboundMessageBlockHeight >=
            latestStateSnapshot.latestOutboundMessageBlockHeight
                ? []
                : this.storage.outboundMessages.getMessageBlocksInRange({
                      upperBlockHash:
                          latestStateSnapshot.latestOutboundMessageBlockHash,
                      lowerBlockHash:
                          onChainSnapshot.latestOutboundMessageBlockHash
                  });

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
            channelId: this.channelId,
            auditingData: LoggerUtils.getAuditingMetadata(auditingData)
        });
        return auditingData;
    }
}
