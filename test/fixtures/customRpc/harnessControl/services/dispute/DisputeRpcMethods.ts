// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import type {
    DisputeService,
    DisputeValidationRun,
    FraudProofCall
} from "./DisputeService";
import {
    DISPUTE_TAMPER_STRATEGIES,
    type DisputeTamperStrategy
} from "./tamperStrategies";
import Clock from "@/Clock";
import ANetworkRpcMethods from "@/rpc/network/ANetworkRpcMethods";

import type NetworkTransport from "@/transport/NetworkTransport";
import type { Bytes, ForkId, Hash, Signature } from "@/types/types";
import { Codec, hash, Type, SignatureUtils } from "@/utils";
import type { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { ZeroAddress } from "ethers";

/** Spec for installing a `constructDispute` tamper (named strategy or shipped body). */
export interface ConstructDisputeStubSpec {
    strategy?: DisputeTamperStrategy;
    /** Source of a `(dispute, args) => void` arrow; must be closure-free. */
    fnBody?: string;
    args?: Record<string, unknown>;
    autoRestore?: boolean;
}

/**
 * Dispute construction / auditing reads + tampering, executed host-side. Only
 * public endpoints live here; helpers/accessors/state are on {@link DisputeService}.
 */
export class DisputeRpcMethods extends ANetworkRpcMethods<DisputeService> {
    constructor(transport: NetworkTransport, service: DisputeService) {
        super(transport, service);
    }

    /** Start the real fork-scoped reduction without awaiting its shared result. */
    public startReduction(forkId: ForkId): boolean {
        void this.service.sm.reductionManager.tryReduce(forkId);
        return true;
    }

    /** Await the real fork-scoped reduction completion. */
    public async awaitReduction(forkId: ForkId): Promise<ForkId | null> {
        return (
            (await this.service.sm.reductionManager.tryReduce(forkId))
                ?.reducedForkId ?? null
        );
    }

    /** Recover missed committed-dispute logs through the production query path. */
    public recoverCommittedDisputes(forkId: ForkId): Promise<number | null> {
        return this.service.recoverCommittedDisputes(forkId);
    }

    public probeReductionScheduleIsolation(
        forkId: ForkId,
        triggerTimestamp: number
    ): boolean {
        this.service.sm.reductionManager.schedule(forkId, triggerTimestamp);
        this.service.sm.reductionManager.schedule(forkId, triggerTimestamp);
        return this.service.sm.reductionManager.hasOperation(forkId);
    }

    /**
     * Construct a dispute for `forkId` and return its structs ABI-encoded.
     * These are ethers/typechain structs (addresses, nested tuples) — JSON
     * serialization over the port flattens ethers `Result`s and nulls fields, so
     * we encode (`Codec.encode`) and let the harness `Codec.decode` them back to
     * plain mutable structs (the spectate sync-payload pattern).
     * `fraudProofCalls` are the manager calls of the fraud proofs our own
     * upload sends before the dispute, each with the slashes it makes.
     */
    public async constructDispute(forkId: ForkId): Promise<{
        encodedDispute: string;
        encodedDisputeConfirmation: string;
        encodedAuditingData: string;
        fraudProofCalls: FraudProofCall[];
    }> {
        const { dispute, auditingData, fraudProofsToApply } =
            await this.service.buildDispute(forkId);
        const disputeConfirmation =
            await this.service.disputeBuilder.sign(dispute);
        return {
            encodedDispute: Codec.encode(dispute, Type.Dispute) as string,
            encodedDisputeConfirmation: Codec.encode(
                disputeConfirmation,
                Type.DisputeConfirmation
            ) as string,
            encodedAuditingData: Codec.encode(
                auditingData,
                Type.DisputeAuditingData
            ) as string,
            fraudProofCalls: fraudProofsToApply.map((fraudProof) =>
                this.service.toFraudProofCall(fraudProof)
            )
        };
    }

    /** Run the real dispute audit on this peer; verdict + stored-proof projection. */
    public runDisputeValidation(
        encodedDispute: string,
        options?: { encodedAuditingData?: string }
    ): Promise<DisputeValidationRun> {
        return this.service.runDisputeValidation(encodedDispute, options);
    }

    /** Run the real checks on a supplied latest state of the dispute. */
    public runLatestStateChecks(
        encodedDispute: string,
        encodedLatestStateSnapshot: string,
        encodedState: Bytes
    ) {
        return this.service.runLatestStateChecks(
            encodedDispute,
            encodedLatestStateSnapshot,
            encodedState
        );
    }

    /**
     * This peer's own proof through `blockHeight` (0: block zero alone at
     * the fork genesis) and the auditing data DisputeManager builds for it, ABI-encoded.
     * `disputeLatestInboundMessageBlockHash` is the bound an auditor recomputes
     * the inbound range with (default: the inbound head not behind that state).
     */
    public async buildOwnAuditingData(
        forkId: ForkId,
        blockHeight: number,
        options?: { disputeLatestInboundMessageBlockHash?: Hash }
    ): Promise<{ encodedStateProof: string; encodedAuditingData: string }> {
        const { stateProof, auditingData } =
            await this.service.buildOwnAuditingData(
                forkId,
                blockHeight,
                options?.disputeLatestInboundMessageBlockHash
            );
        return {
            encodedStateProof: Codec.encode(
                stateProof,
                Type.StateProof
            ) as string,
            encodedAuditingData: Codec.encode(
                auditingData,
                Type.DisputeAuditingData
            ) as string
        };
    }

    /** On-chain kill-period state for `forkId`, as this peer's chain reports it. */
    public async getKillPeriod(forkId: ForkId): Promise<{
        windowExists: boolean;
        isExpired: boolean;
        killPeriodEnd: number;
        blockTimestamp: number;
    }> {
        const sm = this.service.sm;
        const { windowExists, isExpired, killPeriodEnd, blockTimestamp } =
            await sm.stateChannelManagerContract.isKillPeriodExpired(
                sm.channelId,
                forkId
            );
        return {
            windowExists,
            isExpired,
            killPeriodEnd: Number(killPeriodEnd),
            blockTimestamp: Number(blockTimestamp)
        };
    }

    /** Genesis state-snapshot for `forkId`, encoded (`Type.StateSnapshot`), or null. */
    public async getGenesisSnapshotStruct(
        forkId: ForkId
    ): Promise<{ encodedSnapshot: string } | null> {
        const struct = this.service.sm.stateProof
            .getGenesis(forkId)
            ?.toStruct();
        return struct
            ? {
                  encodedSnapshot: Codec.encode(
                      struct,
                      Type.StateSnapshot
                  ) as string
              }
            : null;
    }

    // ===== Tampering =====

    /**
     * Install a `constructDispute` tamper: a named host-side strategy, or a
     * closure-free `(dispute, args) => void` body shipped from the harness.
     */
    public stubConstructDispute(spec: ConstructDisputeStubSpec): boolean {
        let tamper: (dispute: DisputeStruct) => void | Promise<void>;
        if (spec.strategy) {
            const strategy = DISPUTE_TAMPER_STRATEGIES[spec.strategy];
            tamper = (dispute) => strategy(dispute);
        } else if (spec.fnBody) {
            // Callbacks run host-side: `(dispute, sm, args) => …`. `sm` is the
            // live host stateManager, so the body reaches every helper via
            // `sm.p2pManager.localRpc.dispute.*`. `args` carries captured values.
            const fn = new Function(`return (${spec.fnBody})`)() as (
                dispute: DisputeStruct,
                sm: typeof this.service.sm,
                args: Record<string, unknown>
            ) => void | Promise<void>;
            const args = spec.args ?? {};
            tamper = (dispute) => fn(dispute, this.service.sm, args);
        } else {
            throw new Error(
                "stubConstructDispute requires a strategy or fnBody"
            );
        }
        this.service.installConstructDisputeStub(tamper, spec.autoRestore);
        return true;
    }

    public restoreConstructDispute(): boolean {
        return this.service.restoreConstructDispute();
    }

    /** Encoded (`Type.Dispute`) disputes produced while `constructDispute` was stubbed (newest last). */
    public getTamperedDisputes(): { encodedDisputes: string[] } {
        return {
            encodedDisputes: this.service.tamperedDisputes.map(
                (d) => Codec.encode(d, Type.Dispute) as string
            )
        };
    }

    // ===== Storage mutations (dispute scenarios) =====

    /** Set this peer's force-exit flag (voluntary self-removal scenario). */
    public setForceExit(value: boolean): boolean {
        this.service.storage.forceExit.setForceExit(value);
        return true;
    }

    /**
     * This peer's self-removal dispute through its SDK: the force-exit flag,
     * then its dispute. Returns whether its dispute marker is set.
     */
    public async startSelfRemovalDispute(forkId: ForkId): Promise<boolean> {
        this.service.storage.forceExit.setForceExit(true);
        await this.service.disputeManager.dispute(forkId);
        return this.service.storage.disputes.didIDispute(forkId);
    }

    /** The view this peer would share of the active fork now, built without a freeze; null without a provable proof. */
    public async buildView(): Promise<{ encodedView: Bytes } | null> {
        const built =
            await this.service.disputeManager.disputeBuilder.constructDispute(
                this.service.sm.forkId
            );
        return (
            (built && {
                encodedView: Codec.encode(
                    {
                        dispute: built.dispute,
                        auditingData: built.auditingData,
                        fraudProofs: built.fraudProofsToApply,
                        chainBlock:
                            await this.service.sm.eventSyncService.readViewBlock(
                                this.service.sm.channelId
                            )
                    },
                    Type.DisputeView
                )
            }) ??
            null
        );
    }

    /** The merged dispute this peer builds of the given views and the window's committed disputes. */
    public async mergeDisputes(
        encodedViews: Bytes[],
        encodedCommitted: Bytes[]
    ): Promise<{ encodedDispute: Bytes } | null> {
        const decode = (encoded: Bytes) => Codec.decode(encoded, Type.Dispute);
        const merged =
            await this.service.disputeManager.disputeBuilder.buildMerged(
                this.service.sm.forkId,
                encodedViews.map(decode),
                encodedCommitted.map(decode)
            );
        return merged ? { encodedDispute: merged.encodedDispute } : null;
    }

    /** The outcome reduction gives the disputes, at the inbound head of the first; null when this peer cannot compute it. */
    public async reducedOutcome(encodedViews: Bytes[]): Promise<ForkId | null> {
        const { sm } = this.service;
        const views = encodedViews.map((view) =>
            Codec.decode(view, Type.Dispute)
        );
        const { input } = views[0];
        const output =
            await sm.stateChannelManagerContract.reduce.staticCall(views);
        const reduced = await sm.reductionManager[
            "reductionComputationService"
        ]["computeFromOutput"](sm.forkId, {
            latestBlock: output.latestBlock,
            slashedParticipants: output.slashedParticipants,
            timeout: output.timeout,
            selfRemovals: output.selfRemovals,
            // without a window the chain names no head
            latestInboundMessageBlockHash: input.latestInboundMessageBlockHash,
            latestInboundMessageBlockHeight: input.lastInboundMessageBlockHeight
        });
        return reduced?.reducedForkId ?? null;
    }

    /** This peer's last check of a merged dispute; null once it is committed to it. */
    public async commitToMerged(encodedDispute: Bytes): Promise<{
        reason: string;
        hasNewerView: boolean;
        isRetryDue: boolean;
    } | null> {
        const refusal = await this.service.disputeManager.commitToMerged({
            dispute: Codec.decode(encodedDispute, Type.Dispute),
            encodedDispute,
            disputeHash: hash(encodedDispute)
        });
        return refusal
            ? {
                  reason: refusal.reason,
                  hasNewerView: refusal.newerView !== undefined,
                  isRetryDue: refusal.isRetryDue === true
              }
            : null;
    }

    /** Uploads a final dispute; without `signatures` only this peer signs it. */
    public async uploadFinal(
        encodedDispute: Bytes,
        signatures?: Bytes[]
    ): Promise<{ isSettled: boolean; elapsedMs: number; twoBlocksMs: number }> {
        const { disputeManager } = this.service;
        const dispute = Codec.decode(encodedDispute, Type.Dispute);
        const confirmation = signatures
            ? {
                  signedDispute: { encodedDispute, signature: signatures[0] },
                  signatures: signatures.slice(1)
              }
            : await disputeManager.disputeBuilder.sign(dispute);
        const startedAtMs = Date.now();
        const isSettled = await disputeManager.uploadFinal({
            dispute,
            signers: [
                confirmation.signedDispute.signature,
                ...confirmation.signatures
            ].map((signature) =>
                SignatureUtils.getSignerAddress(
                    encodedDispute,
                    signature as Signature
                )
            ),
            confirmation
        });
        return {
            isSettled,
            elapsedMs: Date.now() - startedAtMs,
            twoBlocksMs: Clock.getBlockSpanMs(2)
        };
    }

    /** `DisputeBuilder.isViewMissing` on ABI-encoded disputes. */
    public async isViewMissing(
        encodedDispute: string,
        encodedStanding: string[]
    ): Promise<boolean> {
        const decode = (encoded: string) => Codec.decode(encoded, Type.Dispute);
        return this.service.disputeManager["disputeBuilder"].isViewMissing(
            decode(encodedDispute),
            encodedStanding.map(decode)
        );
    }

    /**
     * Plant a fresh timeout for `participant` at head+1 height on `forkId`,
     * with the preceding block's author and its post as the chain holds it.
     */
    public async plantFreshTimeout(
        forkId: ForkId,
        participant: string
    ): Promise<boolean> {
        const sm = this.service.sm;
        const nextHeight = sm.stateProof.getNextBlockHeight(forkId);
        const previousBlock = sm.stateProof.getPrevious({
            forkId,
            height: nextHeight
        }).block;
        const hasPostedPreviousBlock =
            !!previousBlock &&
            !previousBlock.isGenesis &&
            (
                await sm.stateChannelManagerContract.getBlockCallDataCommitment(
                    sm.channelId,
                    forkId,
                    previousBlock.height,
                    previousBlock.author
                )
            ).found;
        this.service.storage.timeout.storeTimeout(forkId, {
            participant,
            blockHeight: BigInt(nextHeight),
            minTimeStamp: BigInt(Clock.getTimeInSeconds()),
            isForced: false,
            previousBlockProducer: previousBlock?.author ?? ZeroAddress,
            previousBlockProducerPostedCalldata: hasPostedPreviousBlock,
            participantSignatureOnPreviousBlock: "0x"
        });
        return true;
    }
}

export default DisputeRpcMethods;
