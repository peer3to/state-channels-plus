// @spec-test-coverage-ignore: shared tampering staging exercised by mapped dispute-validation cases
import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import type { P2pRuntimeHostRoot } from "@/rpc/internal/roots/P2pRuntimeHostRoot";
import type StateManager from "@/stateManager/StateManager";
import {
    DisputeFraudProofType,
    toSolidityDisputeFraudProofType
} from "@/types/sol-enums";
import { ForkId, Address, Hash, Timestamp } from "@/types/types";
import {
    Logger,
    SignatureUtils,
    Codec,
    Type,
    hash,
    addressesEqual
} from "@/utils";
import type { DisputeFraudStruct } from "@/utils/Codec";
import { tryDecodeCustomError } from "@/utils/evmErrorHandler";
import { blockStructWithTransactionHeader } from "@test/factory";
import type {
    HarnessControlRpc,
    HarnessControlRpcShape
} from "@test/fixtures/customRpc/harnessControl/HarnessControlRpc";
import type { DisputeTamperStrategy } from "@test/fixtures/customRpc/harnessControl/services/dispute/tamperStrategies";
import { PeerTestHarness } from "@test/fixtures/PeerTestHarness";
import type {
    BlockStruct,
    SnapshotDataStruct,
    MessageBlockStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import {
    DisputeStruct,
    DisputeConfirmationStruct,
    DisputeAuditingDataStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import { DisputeFraudProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";
import {
    BaseContract,
    BytesLike,
    ContractTransactionReceipt,
    ContractTransactionResponse,
    isError,
    Signer,
    ZeroAddress
} from "ethers";

export type DisputeTamper = (
    dispute: DisputeStruct,
    disputeConfirmation: DisputeConfirmationStruct,
    auditingData?: DisputeAuditingDataStruct
) => void | Promise<void>;

export type FinalDisputeResolution = {
    forkId: ForkId;
    genesisTimestamp: Timestamp;
};

type PostedDispute = {
    dispute: DisputeStruct;
    disputeConfirmation: DisputeConfirmationStruct;
};

/**
 * Tamper for the host-side `constructDispute` stub. Runs host-side (the body is
 * reconstructed via `new Function`), so it must be closure-free: reach helpers
 * through the injected `sm` (`sm.p2pManager.localRpc.dispute.*`) and pass any
 * captured value via `args`. Reused {@link DisputeTampering} statics are
 * detected and forwarded as named host strategies instead.
 */
export type ConstructDisputeTamper = (
    dispute: DisputeStruct,
    sm: StateManager<HarnessControlRpc>,
    args: Record<string, unknown>
) => void | Promise<void>;

/** Map the harness-side tamper statics to their host-side strategy names. */
const DISPUTE_TAMPER_STRATEGY_BY_FN = new Map<unknown, DisputeTamperStrategy>();

export type ForgeSubmitterSnapshotMutate = (ctx: {
    peerIndex: number;
    originalSnapshotData: SnapshotDataStruct;
    originalOutboundMessageBlock?: MessageBlockStruct;
    blockTimestamp: number;
}) => {
    snapshotData: SnapshotDataStruct;
    outboundMessageBlock?: MessageBlockStruct;
    encodedStateMachineStateOverride?: string;
};

export type ForgedSnapshotBuild = {
    forgedSnapshot: StateSnapshot;
    forgedBlock: Block;
    originalSnapshot: StateSnapshot;
    originalBlockHash: Hash;
    originalOutboundBlock?: MessageBlockStruct;
    mutated: ReturnType<ForgeSubmitterSnapshotMutate>;
};

export class DisputeTampering {
    static tamperAuditingDataHash(dispute: DisputeStruct): void {
        dispute.input.disputeAuditingDataHash = hash("0x42");
    }

    static tamperDoubleFault(dispute: DisputeStruct): void {
        dispute.input.disputeAuditingDataHash = hash("0x42");
        dispute.input.latestStateSnapshotHash = hash("0x43");
    }
    static tamperInvalidStateProof(dispute: DisputeStruct): void {
        dispute.input.latestStateSnapshotHash = hash("0x42");
    }

    static tamperPartialAuditing(dispute: DisputeStruct): void {
        const tamperedStateProof = dispute.input.stateProof;
        if (
            tamperedStateProof.milestones.length === 0 ||
            tamperedStateProof.milestones[0].blockConfirmations.length === 0
        ) {
            throw new Error("No milestones to tamper");
        }

        const firstBc = tamperedStateProof.milestones[0].blockConfirmations[0];
        const block = Codec.decode(
            firstBc.signedBlock.encodedBlock,
            Type.Block
        );

        block.stateSnapshotHash = hash("0xDEADBEEF");
        firstBc.signedBlock.encodedBlock = Codec.encode(block, Type.Block);
    }
    static flipSelfRemovalWithoutOutputRecompute(dispute: DisputeStruct): void {
        dispute.input.selfRemovals = [dispute.input.disputer];
        dispute.input.timeout.participant = ZeroAddress;
        dispute.input.onChainSlashes = [];
    }

    /**
     * Upload posted auditing data with no inbound run. The state-proof checks
     * never bind inboundMessageBlocks to the dispute's stated head, so re-pinning
     * the auditing-data hash keeps the upload accepted while the auditor is
     * handed nothing.
     */
    static emptyPostedInboundRun(
        dispute: DisputeStruct,
        _disputeConfirmation: DisputeConfirmationStruct,
        auditingData?: DisputeAuditingDataStruct
    ): void {
        if (!auditingData) {
            throw new Error("emptyPostedInboundRun needs posted auditing data");
        }
        auditingData.inboundMessageBlocks = [];
        dispute.input.disputeAuditingDataHash = hash(
            Codec.encode(auditingData, Type.DisputeAuditingData)
        );
    }
}

// Reused tamper statics are forwarded to the host as named strategies (they use
// Codec/hash, which a shipped `new Function` body could not reach).
DISPUTE_TAMPER_STRATEGY_BY_FN.set(
    DisputeTampering.tamperAuditingDataHash,
    "tamperAuditingDataHash"
);
DISPUTE_TAMPER_STRATEGY_BY_FN.set(
    DisputeTampering.tamperDoubleFault,
    "tamperDoubleFault"
);
DISPUTE_TAMPER_STRATEGY_BY_FN.set(
    DisputeTampering.tamperInvalidStateProof,
    "tamperInvalidStateProof"
);
DISPUTE_TAMPER_STRATEGY_BY_FN.set(
    DisputeTampering.tamperPartialAuditing,
    "tamperPartialAuditing"
);
DISPUTE_TAMPER_STRATEGY_BY_FN.set(
    DisputeTampering.flipSelfRemovalWithoutOutputRecompute,
    "flipSelfRemovalWithoutOutputRecompute"
);

export class DisputeTamperingActions<
    THost extends
        P2pRuntimeHostRoot<HarnessControlRpcShape> = P2pRuntimeHostRoot<HarnessControlRpc>
> {
    constructor(
        private harness: PeerTestHarness<THost>,
        private logger: Logger
    ) {}

    /**
     * Re-sign the last confirmation of the dispute's last milestone with its
     * transaction header merged with `header`, by the block's own author: a
     * state proof whose header no longer matches `dispute.input`.
     */
    async mismatchLastMilestoneHeader(
        dispute: DisputeStruct,
        header: { channelId?: Hash; forkId?: ForkId }
    ): Promise<void> {
        const confirmation = dispute.input.stateProof.milestones
            .at(-1)
            ?.blockConfirmations.at(-1);
        if (!confirmation)
            throw new Error("mismatchLastMilestoneHeader: no milestone");
        const block = Codec.decode(
            confirmation.signedBlock.encodedBlock,
            Type.Block
        );
        const author = this.harness.peers.find(
            (peer) => peer.address === block.transaction.header.participant
        );
        if (!author)
            throw new Error("mismatchLastMilestoneHeader: author not a peer");
        confirmation.signedBlock = (
            await Block.fromBlockStruct(
                blockStructWithTransactionHeader(block, header),
                author.signer
            )
        ).signedBlock;
    }

    async postTamperedDispute(
        authorPeerIndex: number,
        tamper: DisputeTamper,
        options?: {
            forkId?: ForkId;
            markMalicious?: boolean;
            final?: false;
        }
    ): Promise<PostedDispute & { finalResolution?: undefined }>;
    async postTamperedDispute(
        authorPeerIndex: number,
        tamper: DisputeTamper,
        options: {
            forkId?: ForkId;
            markMalicious?: boolean;
            final: true;
        }
    ): Promise<PostedDispute & { finalResolution: FinalDisputeResolution }>;
    async postTamperedDispute(
        authorPeerIndex: number,
        tamper: DisputeTamper,
        options: {
            forkId?: ForkId;
            markMalicious?: boolean;
            final?: boolean;
        } = {}
    ): Promise<PostedDispute & { finalResolution?: FinalDisputeResolution }> {
        const submit = await this.prepareTamperedDispute(
            authorPeerIndex,
            tamper,
            options
        );
        return submit();
    }

    /** Prepare and sign before opening a window shared by several uploads. */
    async prepareTamperedDispute(
        authorPeerIndex: number,
        tamper: DisputeTamper,
        options: {
            forkId?: ForkId;
            markMalicious?: boolean;
            final?: boolean;
        } = {}
    ) {
        const markMalicious = options?.markMalicious ?? true;
        const forkId = options?.forkId;

        const peer = this.harness.getPeer(authorPeerIndex);
        if (markMalicious) {
            this.harness.contextApi.markMaliciousPeer({
                maliciousPeerIndex: authorPeerIndex
            });
        }
        const targetForkId = forkId || this.harness.activeForkId!;

        const { dispute, disputeConfirmation, auditingData, fraudProofCalls } =
            await this.harness.dispute.fetchConstructedDispute(
                authorPeerIndex,
                targetForkId
            );

        // A malicious direct upload may open its own window. A test that
        // targets conditional admission can explicitly set true in its hook.
        if (markMalicious) dispute.input.requireExistingDisputeWindow = false;
        await tamper(dispute, disputeConfirmation, auditingData);
        await this.resignDispute(peer.signer, dispute, disputeConfirmation);

        if (options.final) {
            const thresholdSet =
                await peer.p2pInstance.stateChannelManagerContract.getOnChainThresholdSet(
                    this.harness.channelId
                );
            const otherSignatures = await Promise.all(
                thresholdSet
                    .filter(
                        (thresholdAddress) =>
                            !addressesEqual(thresholdAddress, peer.address)
                    )
                    .map(async (thresholdAddress) => {
                        const thresholdPeer = this.harness.peers.find((p) =>
                            addressesEqual(p.address, thresholdAddress)
                        );
                        if (!thresholdPeer) {
                            throw new Error(
                                `No harness signer for threshold participant ${thresholdAddress}`
                            );
                        }
                        return (
                            await SignatureUtils.signDispute(
                                dispute,
                                thresholdPeer.signer
                            )
                        ).signature;
                    })
            );
            disputeConfirmation.signatures = otherSignatures as BytesLike[];
        }

        this.logger.debug(
            `Peer ${authorPeerIndex} submitting tampered dispute for fork ${targetForkId}`
        );

        // This upload bypasses the poster's DisputeManager, so its own audit
        // of it would dispute the same window again; the contract takes one
        // dispute per participant per window. Its kills still go out.
        await this.harness.dispute.suppressDisputeInitiation([authorPeerIndex]);
        return async (): Promise<
            PostedDispute & { finalResolution?: FinalDisputeResolution }
        > => {
            const channelManager = peer.p2pInstance.stateChannelManagerContract;
            const [uploadName, uploadArgs]: [string, unknown[]] =
                dispute.postedAuditingData
                    ? [
                          "uploadDisputeWithCalldata",
                          [disputeConfirmation, auditingData]
                      ]
                    : ["uploadDispute", [disputeConfirmation]];
            // as in the peer's own bundle, the proofs of the slashes the
            // dispute still lists land first: the chain refuses a listed
            // address it has not slashed
            const proofCalls = fraudProofCalls
                .filter(({ slashes }) =>
                    slashes.some((slashed) =>
                        dispute.input.onChainSlashes.some((listed) =>
                            addressesEqual(String(listed), slashed)
                        )
                    )
                )
                .map(({ encodedCall }) => encodedCall);
            const hasProofs = proofCalls.length > 0;
            const contract: BaseContract = channelManager;
            const submit = contract.getFunction(
                hasProofs ? "multicall" : uploadName
            );
            const args = hasProofs
                ? [
                      [
                          ...proofCalls,
                          contract.interface.encodeFunctionData(
                              uploadName,
                              uploadArgs
                          )
                      ]
                  ]
                : uploadArgs;
            let receipt;
            try {
                // a proof can replay a transition: it needs its full budget free
                const gas = hasProofs
                    ? {
                          gasLimit:
                              (await submit.estimateGas(...args)) +
                              (await channelManager.getStateTransitionReplayGas())
                      }
                    : {};
                const txResp = (await submit(
                    ...args,
                    gas
                )) as ContractTransactionResponse;
                receipt = await txResp.wait();
            } catch (error) {
                if (!options.final) throw error;
                // a mined revert carries no revert data: replaying the upload
                // on the state its block left names the refusal
                let replayed = "not mined";
                if (isError(error, "CALL_EXCEPTION") && error.receipt) {
                    try {
                        await submit.staticCall(...args, {
                            blockTag: error.receipt.blockNumber
                        });
                        replayed = "the replay passed";
                    } catch (replayError) {
                        replayed =
                            tryDecodeCustomError(replayError)?.name ??
                            "a revert with no custom error";
                    }
                }
                throw new Error(
                    `Threshold-final dispute upload failed for peer ${authorPeerIndex} on fork ${targetForkId} (replayed at its block: ${replayed}): ${error instanceof Error ? error.message : String(error)}`
                );
            }
            if (!receipt) throw new Error("Dispute upload receipt unavailable");

            this.harness.context.tamperedDisputes.push(dispute);

            if (!options.final) return { dispute, disputeConfirmation };

            const committedEvent = receipt.logs
                .map((log) => {
                    try {
                        return channelManager.interface.parseLog(log);
                    } catch {
                        return null;
                    }
                })
                .find(
                    (event) =>
                        (event?.name === "DisputeCommitted" ||
                            event?.name ===
                                "DisputeCommittedWithAuditingData") &&
                        event.args.isFinal === true
                );
            if (!committedEvent) {
                throw new Error(
                    `Threshold signatures did not finalize dispute for peer ${authorPeerIndex} on fork ${targetForkId}`
                );
            }

            return {
                dispute,
                disputeConfirmation,
                finalResolution: {
                    forkId: dispute.outputSnapshotDataHash as ForkId,
                    genesisTimestamp: Number(
                        committedEvent.args.disputeCreationTimestamp
                    )
                }
            };
        };
    }

    async submitForgedFraudProof(
        disputerIndex: number,
        proofType: DisputeFraudProofType,
        buildProof: (ctx: {
            dispute: DisputeStruct;
            genesisSnapshot: StateSnapshot;
        }) => DisputeFraudStruct,
        // default: the disputer submits against its own last initiated
        // dispute, naming itself as the slash
        options: {
            slashes?: string[];
            submitter?: Signer;
            dispute?: DisputeStruct;
        } = {}
    ): Promise<ContractTransactionReceipt> {
        const peer = this.harness.getPeer(disputerIndex);
        if (!options.submitter)
            this.harness.contextApi.markMaliciousPeer({
                maliciousPeerIndex: disputerIndex
            });
        const dispute =
            options.dispute ??
            (peer.eventSpies.onInitiatingDispute!.lastCall
                .args[1] as DisputeStruct);
        const genesisResult = await this.harness
            .control(peer)
            .dispute.getGenesisSnapshotStruct(this.harness.activeForkId!)
            .request();
        if (!genesisResult) {
            throw new Error(
                `submitForgedFraudProof: no genesis snapshot for fork ${this.harness.activeForkId}`
            );
        }
        const genesisSnapshot = StateSnapshot.from(
            Codec.decode(genesisResult.encodedSnapshot, Type.StateSnapshot)
        );
        const proofStruct = buildProof({ dispute, genesisSnapshot });
        const forged: DisputeFraudProofStruct = {
            proofType: toSolidityDisputeFraudProofType(proofType),
            slashes: options.slashes ?? [dispute.input.disputer],
            dispute,
            encodedProof: Codec.encode(proofStruct, proofType)
        };
        const channelManager = options.submitter
            ? this.harness.channelManager.connect(options.submitter)
            : peer.p2pInstance.stateChannelManagerContract;
        const tx = await channelManager.applyDisputeFraudProofs([forged]);
        return (await tx.wait())!;
    }

    /**
     * Install a host-side `constructDispute` tamper on a peer. Reused
     * {@link DisputeTampering} statics are forwarded as named strategies;
     * one-off `(dispute, args) => void` tampers are shipped by source (and must
     * be closure-free — pass captured values via `options.args`). The peer
     * joins no final dispute: the window judges the tampered one.
     */
    async stubConstructDispute(
        peerIndex: number,
        tamper: ConstructDisputeTamper,
        options?: {
            autoRestore?: boolean;
            markMalicious?: boolean;
            args?: Record<string, unknown>;
        }
    ): Promise<void> {
        const peer = this.harness.getPeer(peerIndex);
        if (options?.markMalicious ?? true) {
            this.harness.contextApi.markMaliciousPeer({
                maliciousPeerIndex: peerIndex
            });
        }

        const strategy = DISPUTE_TAMPER_STRATEGY_BY_FN.get(tamper);
        const spec = strategy
            ? { strategy, autoRestore: options?.autoRestore }
            : {
                  fnBody: tamper.toString(),
                  args: options?.args,
                  autoRestore: options?.autoRestore
              };

        // Shipped callbacks may re-sign inner blocks as any peer; give the host
        // the peer keys so it can sign cross-author.
        if (!strategy) {
            await this.harness.ensurePeerSignersRegistered(peer);
        }

        await this.harness
            .control(peer)
            .dispute.stubConstructDispute(spec)
            .request();
        this.logger.debug(`Stubbed constructDispute for peer ${peerIndex}`);
    }

    async restoreConstructDispute(peerIndex: number): Promise<void> {
        await this.harness
            .control(this.harness.getPeer(peerIndex))
            .dispute.restoreConstructDispute()
            .request();
        this.logger.debug(`Restored constructDispute for peer ${peerIndex}`);
    }

    /** Disputes a peer produced while `constructDispute` was stubbed. */
    async getTamperedDisputes(peerIndex: number): Promise<DisputeStruct[]> {
        const { encodedDisputes } = await this.harness
            .control(this.harness.getPeer(peerIndex))
            .dispute.getTamperedDisputes()
            .request();
        return encodedDisputes.map((e) => Codec.decode(e, Type.Dispute));
    }

    async plantFreshTimeoutForNextWriter(disputerIndex: number): Promise<void> {
        const forkId = this.harness.activeForkId;
        if (!forkId) {
            throw new Error(
                "plantFreshTimeoutForNextWriter: no active fork ID — channel must be opened first"
            );
        }
        const peer = this.harness.getPeer(disputerIndex);
        const nextPeer = await this.harness.query.getNextPeerToWrite();
        await this.harness
            .control(peer)
            .dispute.plantFreshTimeout(forkId, nextPeer.address)
            .request();
    }

    async plantFreshTimeoutForParticipant(
        disputerIndex: number,
        participant: string
    ): Promise<void> {
        const forkId = this.harness.activeForkId;
        if (!forkId) {
            throw new Error(
                "plantFreshTimeoutForParticipant: no active fork ID — channel must be opened first"
            );
        }
        await this.harness
            .control(this.harness.getPeer(disputerIndex))
            .dispute.plantFreshTimeout(forkId, participant)
            .request();
    }

    /**
     * The head block of `peerIndex` re-signed with a snapshot `mutate`
     * builds, by its author and every other harness peer but
     * `options.withoutSignerIndices` (peers outside the colluding set).
     */
    async buildForgedSnapshot(
        peerIndex: number,
        mutate: ForgeSubmitterSnapshotMutate,
        options?: { withoutSignerIndices?: number[] }
    ): Promise<ForgedSnapshotBuild> {
        const peer = this.harness.getPeer(peerIndex);
        const forkId = this.harness.activeForkId;
        if (!forkId) {
            throw new Error("buildForgedSnapshot: no active fork ID");
        }

        // Fetch the head block + its snapshot/outbound block from the host; the
        // forged snapshot/block are assembled and signed here (peers' signers
        // are available on the main thread).
        const latest = await this.harness
            .control(peer)
            .query.getLatestBlockInfo(forkId)
            .request();
        if (!latest) {
            throw new Error(
                `buildForgedSnapshot: no latest block for fork ${forkId}`
            );
        }

        const originalResult = await this.harness
            .control(peer)
            .query.getStateSnapshotStructByHash(latest.stateSnapshotHash)
            .request();
        if (!originalResult) {
            throw new Error(
                `buildForgedSnapshot: no snapshot for hash ${latest.stateSnapshotHash}`
            );
        }
        const originalStruct = Codec.decode(
            originalResult.encodedSnapshot,
            Type.StateSnapshot
        );
        const originalSnapshot = StateSnapshot.from(originalStruct);
        const outboundResult = await this.harness
            .control(peer)
            .query.getOutboundMessageBlock(
                originalStruct.snapshotData
                    .latestOutboundMessageBlockHash as string
            )
            .request();
        const originalOutboundBlock = outboundResult
            ? Codec.decode(
                  outboundResult.encodedMessageBlock,
                  Type.MessageBlock
              )
            : undefined;

        const mutated = mutate({
            peerIndex,
            originalSnapshotData: originalStruct.snapshotData,
            originalOutboundMessageBlock: originalOutboundBlock,
            blockTimestamp: Number(originalStruct.timestamp)
        });

        const forgedSnapshot = StateSnapshot.from({
            ...originalStruct,
            snapshotData: mutated.snapshotData
        });

        const forgedBlockStruct: BlockStruct = {
            ...Codec.decode(latest.encodedBlock, Type.Block),
            stateSnapshotHash: forgedSnapshot.hash
        };
        const author = this.peerForBlockAuthor(latest.author);
        const forgedBlock = await Block.fromBlockStruct(
            forgedBlockStruct,
            author.signer
        );
        const confirmationSigs = await Promise.all(
            this.harness.peers
                .filter(
                    (p) =>
                        p !== author &&
                        !options?.withoutSignerIndices?.includes(p.index)
                )
                .map((p) => forgedBlock.sign(p.signer))
        );
        forgedBlock.expandSignatures(confirmationSigs);

        return {
            forgedSnapshot,
            forgedBlock,
            originalSnapshot,
            originalBlockHash: latest.hash as Hash,
            originalOutboundBlock,
            mutated
        };
    }

    private peerForBlockAuthor(participant: Address) {
        const peer = this.harness.peers.find((p) =>
            addressesEqual(p.address, participant)
        );
        if (!peer) {
            throw new Error(`No harness peer for block author ${participant}`);
        }
        return peer;
    }

    /** Re-sign `dispute` into `disputeConfirmation`, dropping co-signatures. */
    async resignDispute(
        signer: Signer,
        dispute: DisputeStruct,
        disputeConfirmation: DisputeConfirmationStruct
    ): Promise<void> {
        const tamperedSig = await SignatureUtils.signDispute(dispute, signer);
        disputeConfirmation.signedDispute = {
            encodedDispute: tamperedSig.encoded,
            signature: tamperedSig.signature as BytesLike
        };
        disputeConfirmation.signatures = [];
    }
}
