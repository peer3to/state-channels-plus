// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import DisputeRpcMethods from "./DisputeRpcMethods";
import type { SignerService } from "../signer/SignerService";
import Clock from "@/Clock";

import type DisputeBuilder from "@/disputeManager/DisputeBuilder";
import type { BuiltDispute } from "@/disputeManager/DisputeBuilder";
import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import type P2PManager from "@/P2PManager";
import ANetworkRpcService from "@/rpc/network/ANetworkRpcService";
import type NetworkTransport from "@/transport/NetworkTransport";
import { DisputeFraudProofType } from "@/types/sol-enums";
import type { Address, Bytes, ForkId, Hash } from "@/types/types";
import { Codec, Type, hash as keccakHash } from "@/utils";
import {
    hash as randomHashFactory,
    blockStructWithTransactionHeader as factoryBlockStructWithHeader
} from "@test/factory";
import { buildOwnProofThrough } from "@test/fixtures/OwnProofThrough";
import type {
    BlockConfirmationStruct,
    BlockStruct,
    SignedBlockStruct,
    TransactionHeaderStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import type {
    DisputeStruct,
    DisputeAuditingDataStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import type {
    FraudProofStruct,
    StateProofStruct
} from "@typechain-types/contracts/V1/types/ProofTypes";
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

/** The manager call that applies one fraud proof, and the slashes it makes. */
export type FraudProofCall = { encodedCall: string; slashes: Address[] };

/** Projection of the dispute fraud proof stored for the audited dispute. */
export type StoredDisputeFraudProof = {
    disputeFraudProofType: DisputeFraudProofType;
    /** Addresses the proof slashes (the disputer). */
    proofSlashes: Address[];
    /** Evidence struct, encoded per its proof type. */
    encodedProof: Bytes;
};

/**
 * Outcome of one real audit plus the stored-proof projection; `obsolete`: the
 * audit failed on a fork whose reduction is already final on chain.
 */
export type DisputeValidationRun = {
    /** Proof stored for this dispute; absent when none was stored. */
    storedProof?: StoredDisputeFraudProof;
    /** All dispute fraud proofs in storage (backs replay/idempotency counts). */
    disputeFraudProofCount: number;
} & (
    | { outcome: "returned"; isValid: boolean }
    | { outcome: "obsolete" }
    | { outcome: "threw"; threwMessage: string }
);

/**
 * Dispute construction / auditing / tampering for the test harness. Accessors,
 * shared state and helpers live here (not on the RpcMethods class) since every
 * RpcMethods method is routable by name at runtime.
 */
export class DisputeService extends ANetworkRpcService<DisputeRpcMethods> {
    /** Disputes produced while `constructDispute` was stubbed (newest last). */
    readonly tamperedDisputes: DisputeStruct[] = [];
    private originalConstructDispute?: DisputeBuilder["constructDispute"];
    private restoreSubmit?: () => void;

    /** Auditing data of the dispute currently being constructed (for sync). */
    private pendingAuditingData?: DisputeAuditingDataStruct;

    constructor(
        p2pManager: P2PManager,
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
    /** The dispute manager's builder: construction has no public entry of its own. */
    get disputeBuilder() {
        return this.disputeManager["disputeBuilder"];
    }
    get agreementManager() {
        return this.sm.agreementManager;
    }

    /** This peer's dispute of `forkId` as its manager constructs it, unsigned. */
    async buildDispute(forkId: ForkId): Promise<BuiltDispute> {
        const built = await this.disputeBuilder.constructDispute(forkId);
        if (!built)
            throw new Error(
                `buildDispute: fork ${forkId} has no provable proof here, or this view is below the chain's anchor`
            );
        return built;
    }

    /** `fraudProof` as the manager call our own upload sends before the dispute. */
    toFraudProofCall(fraudProof: FraudProofStruct): FraudProofCall {
        const { stateChannelManagerContract, channelId } =
            this.p2pManager.stateManager;
        return {
            encodedCall:
                stateChannelManagerContract.interface.encodeFunctionData(
                    "applyFraudProofs",
                    [[fraudProof], { channelId }]
                ),
            slashes: fraudProof.slashes.map(String) as Address[]
        };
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
    private async provesFinalPointBeyondStart(
        forkId: ForkId,
        stateProof: StateProofStruct
    ): Promise<boolean> {
        const walk = await this.agreementManager.walkFromChainAnchor(
            forkId,
            stateProof,
            this.agreementManager.getStoredEvidence(forkId, stateProof)
        );
        if (!walk.valid)
            throw new Error(
                "expected a state proof the chain's walk accepts, but it is invalid"
            );
        return walk.finalizedSnapshot.hash !== walk.start.hash;
    }
    getLatestBlockFromStateProof(stateProof: StateProofStruct) {
        return this.agreementManager.getLatestBlockFromStateProof(stateProof);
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
        // block zero has no author and carries no signature
        if (author === ZeroAddress)
            return {
                encodedBlock: Codec.encode(mapped, Type.Block),
                signature: "0x"
            };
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
     * This peer's own proof through `blockHeight` (0 at the fork genesis:
     * block zero alone; a height in the kept unfinalized tail) with the
     * auditing data its DisputeBuilder builds for it.
     * `disputeLatestInboundMessageBlockHash` bounds the inbound run
     * (default: the inbound head not behind that state).
     */
    async buildOwnAuditingData(
        forkId: ForkId,
        blockHeight: number,
        disputeLatestInboundMessageBlockHash?: Hash
    ): Promise<{
        stateProof: StateProofStruct;
        auditingData: DisputeAuditingDataStruct;
    }> {
        const stateProof = this.sm.stateProof;
        const latestStateSnapshot =
            blockHeight === 0
                ? stateProof.getGenesis(forkId)
                : stateProof.getPrevious({ forkId, height: blockHeight + 1 })
                      .snapshot;
        if (!latestStateSnapshot)
            throw new Error(
                `buildOwnAuditingData: no snapshot at height ${blockHeight} of ${forkId}`
            );
        const built = buildOwnProofThrough(stateProof, forkId, blockHeight);
        // the final point's state, read with the proof: a later finality
        // move would prune it
        const finalizedState = stateProof.getFullState(
            built.finalizedSnapshot.stateMachineStateHash
        );
        if (!finalizedState)
            throw new Error(
                `buildOwnAuditingData: no state of the final point ${built.finalizedSnapshot.hash}`
            );
        const inboundHead = this.storage.inboundMessages.headNotBehind(
            latestStateSnapshot.latestInboundMessageBlockHash,
            latestStateSnapshot.latestInboundMessageBlockHeight
        );
        const auditingData: DisputeAuditingDataStruct =
            await this.disputeBuilder["buildAuditingData"](
                forkId,
                built,
                finalizedState,
                latestStateSnapshot,
                disputeLatestInboundMessageBlockHash ?? inboundHead.hash,
                await this.agreementManager.readChainSnapshot()
            );
        return { stateProof: built.stateProof, auditingData };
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
        return this.replaceWithView(dispute, stateProof, auditingData);
    }

    /**
     * Replace the dispute's proof with an earlier view of this peer, built
     * by `buildOwnAuditingData` while that view was still its maintained
     * proof (pruning drops it once finality moves past it), so the dispute
     * claims that older latest state.
     */
    replaceWithEarlierView(
        dispute: DisputeStruct,
        encodedStateProof: string,
        encodedAuditingData: string
    ): DisputeAuditingDataStruct {
        return this.replaceWithView(
            dispute,
            Codec.decode(encodedStateProof, Type.StateProof),
            Codec.decode(encodedAuditingData, Type.DisputeAuditingData)
        );
    }

    private replaceWithView(
        dispute: DisputeStruct,
        stateProof: StateProofStruct,
        auditingData: DisputeAuditingDataStruct
    ): DisputeAuditingDataStruct {
        dispute.input.stateProof = stateProof;
        dispute.input.latestStateSnapshotHash = StateSnapshot.from(
            auditingData.latestStateSnapshot
        ).hash as `0x${string}`;
        dispute.input.disputeAuditingDataHash = keccakHash(
            Codec.encode(auditingData, Type.DisputeAuditingData)
        ) as `0x${string}`;

        // Keep the upload's auditing data consistent with the replaced proof.
        if (this.pendingAuditingData) {
            Object.assign(this.pendingAuditingData, auditingData);
        }

        return auditingData;
    }

    /**
     * Wrap the manager's dispute construction so each constructed dispute is
     * tampered before the manager signs and submits it, recording it in
     * `tamperedDisputes`.
     */
    installConstructDisputeStub(
        tamper: (dispute: DisputeStruct) => void | Promise<void>,
        autoRestore?: boolean
    ): void {
        const builder = this.disputeBuilder;
        this.restoreConstructDispute();
        const original = builder.constructDispute.bind(builder);
        this.originalConstructDispute = original;
        const tamperBuilt = async (built: BuiltDispute) => {
            // Expose the upload's auditing data so `truncateStateProofToHeight`
            // can keep it in sync after mutating the state proof.
            this.pendingAuditingData = built.auditingData;
            try {
                await tamper(built.dispute);
            } finally {
                this.pendingAuditingData = undefined;
            }
            this.tamperedDisputes.push(built.dispute);
        };
        const { disputeManager } = this;
        const submit = disputeManager["submit"].bind(disputeManager);
        if (autoRestore) {
            // only the first upload is tampered: this peer decides on its honest dispute
            disputeManager["submit"] = async (forkId, built, options) => {
                this.restoreConstructDispute();
                await tamperBuilt(built);
                return submit(forkId, built, options);
            };
            this.restoreSubmit = () => {
                disputeManager["submit"] = submit;
            };
            return;
        }
        builder.constructDispute = async (forkId, options) => {
            const built = await original(forkId, options);
            if (built) await tamperBuilt(built);
            return built;
        };
    }

    restoreConstructDispute(): boolean {
        if (!this.originalConstructDispute) return false;
        this.disputeBuilder.constructDispute = this.originalConstructDispute;
        this.restoreSubmit?.();
        this.restoreSubmit = undefined;
        this.originalConstructDispute = undefined;
        return true;
    }

    /** Run the real dispute audit; project verdict + the stored fraud proof. */
    async runDisputeValidation(
        encodedDispute: string,
        options?: { encodedAuditingData?: string }
    ): Promise<DisputeValidationRun> {
        const dispute = Codec.decode(encodedDispute, Type.Dispute);
        const auditingData = options?.encodedAuditingData
            ? Codec.decode(
                  options.encodedAuditingData,
                  Type.DisputeAuditingData
              )
            : undefined;
        let outcome:
            | { outcome: "returned"; isValid: boolean }
            | { outcome: "obsolete" }
            | { outcome: "threw"; threwMessage: string };
        try {
            const isValid = await this.sm.disputeValidationService.audit(
                dispute,
                auditingData
            );
            outcome =
                isValid === undefined
                    ? { outcome: "obsolete" }
                    : { outcome: "returned", isValid };
        } catch (error) {
            outcome = {
                outcome: "threw",
                threwMessage:
                    error instanceof Error ? error.message : String(error)
            };
        }
        return { ...outcome, ...this.describeStoredProof(dispute) };
    }

    /**
     * The real checks on a dispute's latest state alone, for a latest state
     * the checks before them would stop: `encodedLatestStateSnapshot` with
     * its machine state. The latest block is this peer's tip.
     */
    async runLatestStateChecks(
        encodedDispute: string,
        encodedLatestStateSnapshot: string,
        state: Bytes
    ) {
        const dispute = Codec.decode(encodedDispute, Type.Dispute);
        const snapshot = StateSnapshot.from(
            Codec.decode(encodedLatestStateSnapshot, Type.StateSnapshot)
        );
        const { block } = this.sm.stateProof.getTip(
            dispute.input.forkId as ForkId
        )!;
        const isValid = await this.sm.disputeValidationService[
            "latestStateAudit"
        ].check(dispute, {
            // read only for a dispute without a latest state
            walk: undefined as never,
            chainSnapshot: await this.sm.agreementManager.readChainSnapshot(),
            latest: { block, snapshot, state }
        });
        return { isValid, ...this.describeStoredProof(dispute) };
    }

    private describeStoredProof(
        dispute: DisputeStruct
    ): Pick<DisputeValidationRun, "storedProof" | "disputeFraudProofCount"> {
        const proof =
            this.storage.disputeFraudProofs.getDisputeFraudProofForDispute(
                dispute
            );
        return {
            storedProof: proof
                ? {
                      // stored proofType is the solidity value
                      disputeFraudProofType: fromSolidityDisputeFraudProofType(
                          Number(proof.proofType)
                      ),
                      proofSlashes: (proof.slashes as Address[]).map(
                          String
                      ) as Address[],
                      encodedProof: String(proof.encodedProof)
                  }
                : undefined,
            disputeFraudProofCount:
                this.storage.disputeFraudProofs.getDisputeFraudProofs().length
        };
    }

    /** `null` = the window could not be made locally readable. */
    async recoverCommittedDisputes(forkId: ForkId): Promise<number | null> {
        const window = await this.sm.eventSyncService.loadSynchronizedWindow(
            this.sm.channelId,
            forkId
        );
        return window ? window.commitments.length : null;
    }

    public createRPCMethods(transport: NetworkTransport): DisputeRpcMethods {
        return new DisputeRpcMethods(transport, this);
    }
}

export default DisputeService;
