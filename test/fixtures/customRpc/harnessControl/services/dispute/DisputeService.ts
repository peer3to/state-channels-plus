// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import DisputeRpcMethods from "./DisputeRpcMethods";
import type { HarnessControlRpcShape } from "../../HarnessControlRpc";
import type { SignerService } from "../signer/SignerService";
import Clock from "@/Clock";
import { getEmptyTimeoutStruct } from "@/disputeManager/DisputeBuilder";

import type DisputeManager from "@/disputeManager/DisputeManager";
import type { ConstructDisputeResult } from "@/disputeManager/DisputeManager";
import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import type P2PManager from "@/P2PManager";
import ANetworkRpcService from "@/rpc/network/ANetworkRpcService";
import DisputeFraudProofService from "@/stateManager/dispute/DisputeFraudProofService";
import type { StateProofEvidence } from "@/stateProof/types";
import type NetworkTransport from "@/transport/NetworkTransport";
import { DisputeFraudProofType } from "@/types/sol-enums";
import type { Address, BlockHeight, Bytes, ForkId, Hash } from "@/types/types";
import { SignatureUtils, Codec, Type, hash as keccakHash } from "@/utils";
import {
    hash as randomHashFactory,
    blockStructWithTransactionHeader as factoryBlockStructWithHeader
} from "@test/factory";
import { selectMilestoneSnapshots } from "@test/fixtures/PostedMilestoneSnapshots";
import type {
    BlockConfirmationStruct,
    BlockStruct,
    SignedBlockStruct,
    StateSnapshotStruct,
    TransactionHeaderStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import type {
    DisputeStruct,
    DisputeConfirmationStruct,
    DisputeAuditingDataStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import type { StateProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";
import { BytesLike, ZeroAddress, ZeroHash } from "ethers";

type BlockTransform = (bs: BlockStruct) => BlockStruct;

// inverse of src's toSolidityDisputeFraudProofType (value % 200)
const fromSolidityDisputeFraudProofType = (
    value: number
): DisputeFraudProofType => {
    const tsValue = value + 200;
    if (DisputeFraudProofType[tsValue] === undefined) {
        throw new Error(
            `Unknown solidity DisputeFraudProofType value: ${value}`
        );
    }
    return tsValue;
};

/** Projection of the dispute fraud proof stored for the audited dispute. */
export type StoredDisputeFraudProof = {
    disputeFraudProofType: DisputeFraudProofType;
    /** Participant the proof accuses. */
    proofParticipant: Address;
    /** Evidence struct, encoded per its proof type. */
    encodedProof: Bytes;
};

/** Outcome of one real `validateDispute` run plus the stored-proof projection. */
export type DisputeValidationRun = {
    /** Proof stored for this dispute; absent when none was stored. */
    storedProof?: StoredDisputeFraudProof;
    /** All dispute fraud proofs in storage (backs replay/idempotency counts). */
    disputeFraudProofCount: number;
} & (
    | { outcome: "returned"; isValid: boolean }
    | { outcome: "threw"; threwMessage: string }
);

/**
 * Dispute construction / auditing / tampering for the test harness. Accessors,
 * shared state and helpers live here (not on the RpcMethods class) since every
 * RpcMethods method is routable by name at runtime.
 */
export class DisputeService extends ANetworkRpcService<
    DisputeRpcMethods,
    P2PManager<HarnessControlRpcShape>
> {
    /** Disputes produced while `constructDispute` was stubbed (newest last). */
    readonly tamperedDisputes: DisputeStruct[] = [];
    private originalConstructDispute?: DisputeManager["constructDispute"];

    /** Auditing data of the dispute currently being constructed (for sync). */
    private pendingAuditingData?: DisputeAuditingDataStruct;

    constructor(
        p2pManager: P2PManager<HarnessControlRpcShape>,
        private readonly signerService: SignerService
    ) {
        super(
            p2pManager.rpcRouter,
            p2pManager.stateManager.logger.child({
                component: "HarnessDisputeService"
            })
        );
    }

    get sm() {
        return this.p2pManager.stateManager;
    }
    get storage() {
        return this.sm.storage;
    }
    get disputeManager() {
        return this.sm.disputeManager;
    }
    get agreementManager() {
        return this.sm.agreementManager;
    }

    // ===== Callback utilities (reached via the injected stateManager) =====
    //
    // Tamper callbacks run host-side via `new Function`, so the helpers they
    // need can't be imported in the callback's (lost) lexical scope — they reach
    // them through `sm.p2pManager.localRpc.dispute.*` instead.

    /** Random 32-byte hash (factory `hash()`). */
    randomHash(): `0x${string}` {
        return randomHashFactory();
    }
    /** Deterministic keccak hash of `data` (utils `hash()`). */
    hash(data: BytesLike): `0x${string}` {
        return keccakHash(data) as `0x${string}`;
    }
    get zeroHash(): string {
        return ZeroHash;
    }
    get zeroAddress(): string {
        return ZeroAddress;
    }
    blockStructWithTransactionHeader(
        bs: BlockStruct,
        header: Partial<TransactionHeaderStruct>
    ): BlockStruct {
        return factoryBlockStructWithHeader(bs, header);
    }
    /** ABI-encode a block struct (`Type.Block`). */
    encodeBlock(block: BlockStruct): string {
        return Codec.encode(block, Type.Block) as string;
    }
    /** Current time in seconds (SDK `Clock`). */
    nowSeconds(): number {
        return Clock.getTimeInSeconds();
    }
    /**
     * Asserts the chain's walk (AgreementManager.walkFromChainAnchor) accepts
     * `stateProof` and proves no final point beyond its trusted start: the
     * latest state is an unfinalized tail.
     */
    async expectUnfinalizedStateProof(
        forkId: ForkId,
        stateProof: StateProofStruct
    ): Promise<void> {
        if (await this.provesFinalPointBeyondStart(forkId, stateProof))
            throw new Error(
                "expected an unfinalized state proof, but it proves a final point beyond its start"
            );
    }
    /**
     * Asserts the chain's walk accepts `stateProof` and proves a final point
     * beyond its trusted start (a threshold-proven milestone).
     */
    async expectFinalizedStateProof(
        forkId: ForkId,
        stateProof: StateProofStruct
    ): Promise<void> {
        if (!(await this.provesFinalPointBeyondStart(forkId, stateProof)))
            throw new Error(
                "expected a finalized state proof, but it proves no final point beyond its start"
            );
    }
    /**
     * The snapshot each milestone's first block of `stateProof` commits to,
     * as this peer holds it (block history or proof evidence) or executed it
     * before pruning; undefined when it has none.
     */
    heldMilestoneSnapshots(
        stateProof: StateProofStruct
    ): (StateSnapshot | undefined)[] {
        return stateProof.milestones.map(({ blockConfirmations: [first] }) => {
            const block = first && Block.tryFromBlockConfirmation(first);
            if (!block) return undefined;
            const hash = block.stateSnapshotHash;
            return (
                this.storage.getSnapshotIncludingEvidence(hash) ??
                this.p2pManager.localRpc.query.executedHistory.getPoint(hash)
                    ?.snapshot
            );
        });
    }

    /**
     * The `milestoneSnapshots` this peer's upload of `stateProof` posts: from
     * `own`, else the ones this peer holds or executed, else the fork genesis.
     */
    uploadMilestoneSnapshots(
        forkId: ForkId,
        stateProof: StateProofStruct,
        own: StateSnapshotStruct[]
    ): StateSnapshotStruct[] {
        return selectMilestoneSnapshots(
            stateProof,
            [
                ...own,
                ...this.heldMilestoneSnapshots(stateProof).flatMap(
                    (snapshot) => (snapshot ? [snapshot.toStruct()] : [])
                )
            ],
            () =>
                this.storage.stateSnapshots
                    .getGenesisSnapshotByForkId(forkId)!
                    .toStruct()
        );
    }

    /**
     * The walk evidence of `stateProof` this peer holds; the fork genesis
     * fills an entry it does not hold.
     */
    heldEvidence(
        forkId: ForkId,
        stateProof: StateProofStruct
    ): StateProofEvidence {
        return {
            genesisStateSnapshotData:
                this.storage.stateSnapshots.getGenesisSnapshotByForkId(forkId)!
                    .snapshotData,
            milestoneSnapshots: this.uploadMilestoneSnapshots(
                forkId,
                stateProof,
                []
            )
        };
    }
    private async provesFinalPointBeyondStart(
        forkId: ForkId,
        stateProof: StateProofStruct
    ): Promise<boolean> {
        const walk = await this.agreementManager.walkFromChainAnchor(
            forkId,
            stateProof,
            this.heldEvidence(forkId, stateProof)
        );
        if (!walk.valid)
            throw new Error(
                "expected a state proof the chain's walk accepts, but it is invalid"
            );
        const start =
            walk.start ??
            this.storage.stateSnapshots.getGenesisSnapshotByForkId(forkId)!;
        return walk.finalizedSnapshot.hash !== start.hash;
    }
    getLatestBlockFromStateProof(stateProof: StateProofStruct) {
        return this.sm.diamondStateMachine.localDiamondContract.getLatestBlockFromStateProof(
            stateProof
        );
    }

    /** Author of the block at `height` within `stateProof`, or null. */
    blockAuthorAtHeightFromProof(
        stateProof: StateProofStruct,
        height: number
    ): string | null {
        const authorAt = (encoded: BytesLike): string | null => {
            const block = Codec.decode(encoded, Type.Block) as {
                transaction: {
                    header: { participant: string; transactionCnt: bigint };
                };
            };
            return Number(block.transaction.header.transactionCnt) === height
                ? block.transaction.header.participant
                : null;
        };
        for (const m of stateProof.milestones) {
            for (const bc of m.blockConfirmations) {
                const author = authorAt(bc.signedBlock.encodedBlock);
                if (author) return author;
            }
        }
        return null;
    }

    // ===== State-proof tampering (reached via the injected stateManager) =====

    /** Set `dispute.input.forkId` and rewrite every block in stateProof to it. */
    async rewriteUniformForkIdInDispute(
        dispute: DisputeStruct,
        forkId: ForkId
    ): Promise<void> {
        dispute.input.forkId = forkId;
        const proof = dispute.input.stateProof;
        const setForkId: BlockTransform = (bs) =>
            factoryBlockStructWithHeader(bs, { forkId });

        for (let m = 0; m < proof.milestones.length; m++) {
            const bcs = proof.milestones[m]!.blockConfirmations;
            for (let j = 0; j < bcs.length; j++) {
                await this.rewriteMilestoneSignedBlockAtIndex(
                    dispute,
                    m,
                    j,
                    setForkId
                );
            }
        }
    }

    async rewriteLastMilestoneSignedBlockInDispute(
        dispute: DisputeStruct,
        transform: BlockTransform
    ): Promise<void> {
        const proof = dispute.input.stateProof;
        if (proof.milestones.length === 0) {
            throw new Error(
                "rewriteLastMilestoneSignedBlockInDispute: stateProof.milestones is empty"
            );
        }
        const lastMilestoneIndex = proof.milestones.length - 1;
        const lastM = proof.milestones[lastMilestoneIndex];
        if (lastM.blockConfirmations.length === 0) {
            throw new Error(
                "rewriteLastMilestoneSignedBlockInDispute: last milestone has no blockConfirmations"
            );
        }
        await this.rewriteMilestoneSignedBlockAtIndex(
            dispute,
            lastMilestoneIndex,
            lastM.blockConfirmations.length - 1,
            transform
        );
    }

    async rewriteLastMilestoneBlockConfirmationInDispute(
        dispute: DisputeStruct,
        transform: BlockTransform
    ): Promise<void> {
        const proof = dispute.input.stateProof;
        if (proof.milestones.length === 0) {
            throw new Error(
                "rewriteLastMilestoneBlockConfirmationInDispute: stateProof.milestones is empty"
            );
        }
        const milestone = proof.milestones.at(-1)!;
        if (milestone.blockConfirmations.length === 0) {
            throw new Error(
                "rewriteLastMilestoneBlockConfirmationInDispute: last milestone has no blockConfirmations"
            );
        }
        const blockConfirmationIndex = milestone.blockConfirmations.length - 1;
        milestone.blockConfirmations[blockConfirmationIndex] =
            await this.remapBlockConfirmation(
                milestone.blockConfirmations[blockConfirmationIndex],
                transform
            );
    }

    async appendLastMilestoneSignedBlockInDispute(
        dispute: DisputeStruct,
        transform: BlockTransform
    ): Promise<void> {
        const milestone = dispute.input.stateProof.milestones.at(-1);
        const source = milestone?.blockConfirmations.at(-1);
        if (!milestone || !source) {
            throw new Error(
                "appendLastMilestoneSignedBlockInDispute: milestone block missing"
            );
        }
        milestone.blockConfirmations.push({
            signedBlock: await this.remapSignedBlock(
                source.signedBlock,
                transform
            ),
            signatures: []
        });
    }

    async rewriteMilestoneSignedBlockAtIndex(
        dispute: DisputeStruct,
        milestoneIndex: number,
        blockConfirmationIndex: number,
        transform: BlockTransform
    ): Promise<void> {
        const proof = dispute.input.stateProof;
        if (milestoneIndex < 0 || milestoneIndex >= proof.milestones.length) {
            throw new Error(
                `rewriteMilestoneSignedBlockAtIndex: milestoneIndex ${milestoneIndex} out of range (have ${proof.milestones.length} milestones)`
            );
        }
        const milestone = proof.milestones[milestoneIndex];
        if (
            blockConfirmationIndex < 0 ||
            blockConfirmationIndex >= milestone.blockConfirmations.length
        ) {
            throw new Error(
                `rewriteMilestoneSignedBlockAtIndex: blockConfirmationIndex ${blockConfirmationIndex} out of range (have ${milestone.blockConfirmations.length} blockConfirmations in milestone ${milestoneIndex})`
            );
        }
        const { signedBlock, signatures } =
            milestone.blockConfirmations[blockConfirmationIndex];
        milestone.blockConfirmations[blockConfirmationIndex] = {
            signedBlock: await this.remapSignedBlock(signedBlock, transform),
            signatures
        };
    }

    /** Re-encode + re-sign a block after `transform`, as its (transformed) author. */
    private async remapSignedBlock(
        signedBlock: SignedBlockStruct,
        transform: BlockTransform
    ): Promise<SignedBlockStruct> {
        const mapped = transform(
            Block.fromSignedBlock(signedBlock).blockStruct
        );
        const author = mapped.transaction.header.participant as string;
        const signer = this.signerService.signerForAddress(author);
        return (await Block.fromBlockStruct(mapped, signer)).signedBlock;
    }

    private async remapBlockConfirmation(
        blockConfirmation: BlockConfirmationStruct,
        transform: BlockTransform
    ): Promise<BlockConfirmationStruct> {
        const originalBlock = Block.fromBlockConfirmation(blockConfirmation);
        const confirmationSigners = await Promise.all(
            blockConfirmation.signatures.map(async (signature) =>
                String(
                    await originalBlock.signatureToAddress(signature as string)
                )
            )
        );
        const signedBlock = await this.remapSignedBlock(
            blockConfirmation.signedBlock,
            transform
        );
        const mappedBlock = Block.fromSignedBlock(signedBlock);
        const signatures = await Promise.all(
            confirmationSigners.map(async (address) =>
                String(
                    await mappedBlock.sign(
                        this.signerService.signerForAddress(address)
                    )
                )
            )
        );
        return { signedBlock, signatures };
    }

    /**
     * This peer's own proof through `blockHeight` (`blockHeight` -1: the
     * empty genesis proof) with the auditing data its DisputeBuilder
     * reconstructs for it. `disputeLatestInboundMessageBlockHash` bounds the
     * inbound run (default: the inbound head not behind that state).
     * `finalizeThrough`: the blocks above that height are not advanced over.
     */
    async buildOwnAuditingData(
        forkId: ForkId,
        blockHeight: number,
        disputeLatestInboundMessageBlockHash?: Hash,
        finalizeThrough?: BlockHeight
    ): Promise<{
        stateProof: StateProofStruct;
        auditingData: DisputeAuditingDataStruct;
    }> {
        return this.p2pManager.localRpc.stub.withHeadAt(
            forkId,
            blockHeight,
            () =>
                this.buildAuditingDataAt(
                    forkId,
                    blockHeight,
                    disputeLatestInboundMessageBlockHash
                ),
            finalizeThrough
        );
    }

    private async buildAuditingDataAt(
        forkId: ForkId,
        blockHeight: number,
        disputeLatestInboundMessageBlockHash?: Hash
    ): Promise<{
        stateProof: StateProofStruct;
        auditingData: DisputeAuditingDataStruct;
    }> {
        const latestStateSnapshot = this.sm.stateProofModule.snapshotAt({
            forkId,
            height: blockHeight
        });
        if (!latestStateSnapshot)
            throw new Error(
                `buildOwnAuditingData: no snapshot at height ${blockHeight} of ${forkId}`
            );
        const inboundHead = this.storage.inboundMessages.headNotBehind(
            latestStateSnapshot.latestInboundMessageBlockHash,
            latestStateSnapshot.latestInboundMessageBlockHeight
        );
        const { stateProof } = await this.sm.stateProofModule.buildStateProof(
            forkId,
            blockHeight
        );
        const auditingData = await this.disputeManager[
            "disputeBuilder"
        ].reconstructAuditingData({
            channelId: this.sm.channelId,
            forkId,
            latestStateSnapshotHash: latestStateSnapshot.hash,
            stateProof,
            onChainSlashes: [],
            disputeAuditingDataHash: ZeroHash,
            disputer: this.sm.signerAddress,
            timeout: getEmptyTimeoutStruct(),
            selfRemoval: false,
            requireExistingDisputeWindow: false,
            latestInboundMessageBlockHash:
                disputeLatestInboundMessageBlockHash ?? inboundHead.hash,
            lastInboundMessageBlockHeight: inboundHead.height
        });
        return { stateProof, auditingData };
    }

    /**
     * The calldata bytes of the kill of `dispute` by an `InvalidDisputeReason`
     * proof over `latestStateSnapshot`, sent alone: src's
     * `DisputeFraudProofService` builds the dispute fraud proof and the
     * dispute manager encodes it.
     */
    invalidReasonKillBytes(
        dispute: DisputeStruct,
        latestStateSnapshot: StateSnapshotStruct
    ): number {
        const disputeFraudProof = new DisputeFraudProofService(
            this.storage,
            this.logger
        ).toDisputeFraudProof(dispute, {
            type: DisputeFraudProofType.InvalidDisputeReason,
            struct: { latestStateSnapshot }
        });
        return this.disputeManager.encodeKill(disputeFraudProof).killBytes;
    }

    /** `disputeManager.encodeUpload` of the dispute `disputeConfirmation` signs. */
    uploadEncoding(
        disputeConfirmation: DisputeConfirmationStruct,
        auditingData: DisputeAuditingDataStruct
    ) {
        const dispute = Codec.decode(
            String(disputeConfirmation.signedDispute.encodedDispute),
            Type.Dispute
        );
        return this.disputeManager.encodeUpload(
            dispute,
            disputeConfirmation,
            auditingData
        );
    }

    /**
     * Replace the dispute's proof with this peer's own proof through
     * `targetHeight` and recompute auditing data + hashes for it, so the
     * dispute claims an older latest state.
     */
    async truncateStateProofToHeight(
        dispute: DisputeStruct,
        targetHeight: number
    ): Promise<DisputeAuditingDataStruct> {
        const { stateProof, auditingData } = await this.buildOwnAuditingData(
            dispute.input.forkId as ForkId,
            targetHeight,
            dispute.input.latestInboundMessageBlockHash as Hash
        );
        dispute.input.stateProof = stateProof;
        dispute.input.latestStateSnapshotHash = StateSnapshot.from(
            auditingData.latestStateSnapshot
        ).hash as `0x${string}`;
        dispute.input.disputeAuditingDataHash = keccakHash(
            Codec.encode(auditingData, Type.DisputeAuditingData)
        ) as `0x${string}`;

        // Keep the upload's auditing data consistent with the truncated proof.
        if (this.pendingAuditingData) {
            Object.assign(this.pendingAuditingData, auditingData);
        }

        return auditingData;
    }

    /** Re-sign a (tampered) dispute with this peer's signer. */
    async resignDispute(
        dispute: DisputeStruct,
        disputeConfirmation: DisputeConfirmationStruct
    ): Promise<void> {
        const signed = await SignatureUtils.signDispute(
            dispute,
            this.sm.signer
        );
        disputeConfirmation.signedDispute = {
            encodedDispute: signed.encoded,
            signature: signed.signature as string
        };
        disputeConfirmation.signatures = [];
    }

    /**
     * Wrap `disputeManager.constructDispute` so each constructed dispute is
     * tampered (and re-signed) before use, recording it in `tamperedDisputes`.
     */
    installConstructDisputeStub(
        tamper: (
            dispute: DisputeStruct,
            disputeConfirmation: DisputeConfirmationStruct,
            auditingData: ConstructDisputeResult["auditingData"]
        ) => void | Promise<void>,
        autoRestore?: boolean
    ): void {
        const dm = this.disputeManager;
        this.restoreConstructDispute();
        const original = dm.constructDispute.bind(dm);
        this.originalConstructDispute = original;
        dm.constructDispute = async (forkId, options) => {
            const result = await original(forkId, options);
            if (!result) return result;
            // Expose the upload's auditing data so `truncateStateProofToHeight`
            // can keep it in sync after mutating the state proof.
            this.pendingAuditingData = result.auditingData;
            try {
                await tamper(
                    result.dispute,
                    result.disputeConfirmation,
                    result.auditingData
                );
            } finally {
                this.pendingAuditingData = undefined;
            }
            // an upload without auditing data posts the snapshots the
            // tampered proof's milestones commit to
            if (!result.dispute.postedAuditingData)
                result.auditingData.milestoneSnapshots =
                    this.uploadMilestoneSnapshots(
                        forkId,
                        result.dispute.input.stateProof,
                        result.auditingData.milestoneSnapshots
                    );
            await this.resignDispute(
                result.dispute,
                result.disputeConfirmation
            );
            this.tamperedDisputes.push(result.dispute);
            if (autoRestore) this.restoreConstructDispute();
            return result;
        };
    }

    restoreConstructDispute(): boolean {
        if (!this.originalConstructDispute) return false;
        this.disputeManager.constructDispute = this.originalConstructDispute;
        this.originalConstructDispute = undefined;
        return true;
    }

    /** Both sources the audit's inbound-hash check consults, read separately. */
    async probeDisputeInboundHashSources(
        encodedDispute: string
    ): Promise<{ local: boolean; rpc: boolean }> {
        const dispute = Codec.decode(encodedDispute, Type.Dispute);
        return {
            local: await this.sm.diamondStateMachine.localDiamondContract.isDisputeInboundHashValid.staticCall(
                dispute
            ),
            rpc: await this.sm.stateChannelManagerContract.isDisputeInboundHashValid.staticCall(
                dispute
            )
        };
    }

    /**
     * Run the real dispute audit; project verdict + the stored fraud proof.
     * Posted auditing data carries its own milestone snapshots.
     */
    async runDisputeValidation(
        encodedDispute: string,
        options:
            | { encodedAuditingData: string }
            | { encodedMilestoneSnapshots: string[] }
    ): Promise<DisputeValidationRun> {
        const dispute = Codec.decode(encodedDispute, Type.Dispute);
        const auditingData =
            "encodedAuditingData" in options
                ? Codec.decode(
                      options.encodedAuditingData,
                      Type.DisputeAuditingData
                  )
                : undefined;
        const milestoneSnapshots =
            "encodedMilestoneSnapshots" in options
                ? options.encodedMilestoneSnapshots.map((encoded) =>
                      Codec.decode(encoded, Type.StateSnapshot)
                  )
                : auditingData!.milestoneSnapshots;
        let outcome:
            | { outcome: "returned"; isValid: boolean }
            | { outcome: "threw"; threwMessage: string };
        try {
            outcome = {
                outcome: "returned",
                isValid: await this.sm.disputeValidationService.validateDispute(
                    dispute,
                    milestoneSnapshots,
                    auditingData
                )
            };
        } catch (error) {
            outcome = {
                outcome: "threw",
                threwMessage:
                    error instanceof Error ? error.message : String(error)
            };
        }
        const proof =
            this.storage.disputeFraudProofs.getDisputeFraudProofForDispute(
                dispute
            );
        return {
            ...outcome,
            storedProof: proof
                ? {
                      // stored proofType is the solidity value
                      disputeFraudProofType: fromSolidityDisputeFraudProofType(
                          Number(proof.proofType)
                      ),
                      proofParticipant: String(proof.participant),
                      encodedProof: String(proof.encodedProof)
                  }
                : undefined,
            disputeFraudProofCount:
                this.storage.disputeFraudProofs.getDisputeFraudProofs().length
        };
    }

    /** `null` = the window could not be made locally readable. */
    async recoverCommittedDisputes(forkId: ForkId): Promise<number | null> {
        const commitments =
            await this.sm.eventSyncService.loadSynchronizedWindowCommitments(
                this.sm.channelId,
                forkId
            );
        return commitments ? commitments.length : null;
    }

    public createRPCMethods(transport: NetworkTransport): DisputeRpcMethods {
        return new DisputeRpcMethods(transport, this);
    }
}

export default DisputeService;
