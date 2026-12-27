import { ForkId } from "../types/types";
import type StateManager from "@/stateManager/StateManager";
import {
    DisputeFraudProofType,
    FraudProofType,
    toSolidityDisputeFraudProofType,
    toSolidityFraudProofType
} from "@/types/sol-enums";
import {
    CustomEvmError,
    isRefusedSubmission,
    Logger,
    tryDecodeCustomError,
    tryHandleEvmError
} from "@/utils";
import { config } from "@/utils/config";
import { errorMessage } from "@/utils/errorMessage";
import type {
    ContractErrorName,
    EvmErrorHandlers
} from "@/utils/evmErrorHandler";
import { withGasHeadroom } from "@/utils/gas";
import { errorAbis } from "@/utils/GeneratedArtifacts";
import { reportFatal } from "@/utils/reportFatal";
import {
    DisputeFraudProofStruct,
    FraudProofStruct
} from "@typechain-types/contracts/V1/types/ProofTypes";
import { ethers } from "ethers";

// The chain-state races the chain refuses a kill with when the kill's
// premise moved since the audit: the manager audits the killed dispute
// again against current chain state.
const KILL_CHAIN_STATE_RACES: readonly ContractErrorName[] = [
    "RaceConditionOnChainSlashes",
    "RaceConditionBlockHeightTooOld"
];

// A WrongGenesis proof, alone or wrapped in a kill, lost the origin window or
// the genesis timestamp it is judged with: it is not retried.
const LOST_GENESIS_RACES: readonly ContractErrorName[] = [
    "RaceConditionDisputeWindowNotOpen",
    "RaceConditionGenesisTimestampNotAvailable"
];

// The chain no longer judges a fraud proof: the next selection leaves it out.
export const STALE_FRAUD_PROOF_RACES: readonly ContractErrorName[] = [
    "RaceConditionBlockHeightTooOld",
    ...LOST_GENESIS_RACES
];

const CONTRACT_ERROR_NAMES: readonly ContractErrorName[] = [
    ...errorAbis.map(({ name }) => name),
    "Error",
    "Panic"
];

/** The encoded calls the chain refused in one attempt. */
export type RefusedCalls = readonly string[];

/** The proofs and, last, our encoded upload of one attempt: each is a call of its own. */
export type DisputeBundle = {
    forkId: ForkId;
    proofs: readonly (DisputeFraudProofStruct | FraudProofStruct)[];
    uploadCall?: string;
    /** what the chain refused in the attempt before this one */
    refusedCalls?: RefusedCalls;
};

type CallFailure = { index: number; error: CustomEvmError };

/**
 * A sent bundle; without `tx` the chain refused its only call before it was
 * mined (`refusal`), or the node refused the transaction at submission
 * (no `refusal`).
 */
export type SentBundle = {
    bundle: DisputeBundle;
    calls: readonly string[];
    tx?: ethers.TransactionResponse;
    /** a replaying bundle's capped limit, kept by a resend of its revert */
    replayGasLimit?: bigint;
    refusal?: CustomEvmError;
};

/** What the chain refused of a settled bundle; every other call landed. */
export type BundleOutcome = {
    refusedCalls: RefusedCalls;
    /** a race in KILL_CHAIN_STATE_RACES refused the kill */
    isKillRaced: boolean;
    uploadRefusal?: CustomEvmError;
    /** the node refused the transaction at submission: nothing landed */
    isRefusedAtSubmission?: true;
};

/**
 * Whether the chain replays a state transition to judge `proof`, so the
 * transaction carrying it must fund the replay (see gasLimitFor).
 * DisputeInvalidBlockInStateProofApplyFraudProof counts whatever proof it
 * wraps: funding a replay that does not run only raises the limit.
 */
function doesReplayStateTransition(
    proof: FraudProofStruct | DisputeFraudProofStruct
): boolean {
    const proofType = Number(proof.proofType);
    if (!("dispute" in proof))
        return (
            proofType ===
            toSolidityFraudProofType(FraudProofType.BlockInvalidStateTransition)
        );
    return (
        proofType ===
            toSolidityDisputeFraudProofType(
                DisputeFraudProofType.TimeoutCalldataPosted
            ) ||
        proofType ===
            toSolidityDisputeFraudProofType(
                DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
            )
    );
}

/**
 * Sends the dispute manager's transactions, a kill, fraud proofs and our
 * upload in any combination, and reads the chain's answer to each call. The
 * calls are independent: a failed one undoes only itself. A single call goes
 * directly, so the chain can refuse it before it is mined. Owns the
 * transaction's gas limit, its resend and the meaning of a refused proof;
 * the manager interprets a refused upload.
 */
export default class DisputeBundleSender {
    // The manager's getStateTransitionReplayGas, read on the first replaying send.
    private stateTransitionReplayGas?: Promise<bigint>;

    constructor(
        private readonly stateManager: StateManager,
        private readonly logger: Logger
    ) {}

    /**
     * Sends `bundle`. A call the chain refused in the attempt before is
     * fatal before anything is sent: the fresh construction or audit and the
     * chain disagree. Compared per call, so a retry that drops landed proofs
     * cannot repeat a refused one unnoticed.
     */
    public async send(bundle: DisputeBundle): Promise<SentBundle> {
        const { interface: manager } =
            this.stateManager.stateChannelManagerContract;
        const calls = bundle.proofs.map((proof) => this.encodeProof(proof));
        if (bundle.uploadCall) calls.push(bundle.uploadCall);
        if (calls.some((call) => bundle.refusedCalls?.includes(call)))
            throw reportFatal(
                new Error(
                    "dispute - the next attempt would repeat a call the chain refused"
                )
            );
        const data =
            calls.length === 1
                ? calls[0]
                : manager.encodeFunctionData("multicallIndependent", [calls]);
        const doesReplay = bundle.proofs.some(doesReplayStateTransition);
        try {
            const gasLimit = await this.gasLimitFor(data, doesReplay);
            const tx = await this.stateManager.signer.sendTransaction({
                to: await this.stateManager.stateChannelManagerContract.getAddress(),
                data,
                gasLimit
            });
            return {
                bundle,
                calls,
                tx,
                replayGasLimit: doesReplay ? gasLimit : undefined
            };
        } catch (error) {
            // nothing was sent, so nothing is resent: the answer is no receipt
            const refusal = (await this.interpretFailure(
                error,
                bundle,
                calls
            )) as CustomEvmError | undefined;
            return { bundle, calls, refusal };
        }
    }

    /**
     * Waits for `sent` and reads what the chain refused; nothing when the
     * node refused the transaction at submission. A kill whose
     * WrongGenesis proof lost its genesis is dropped from storage: it is not
     * retried. A proof refused for any reason but a known race is fatal.
     */
    public async readOutcome(sent: SentBundle): Promise<BundleOutcome> {
        const { bundle, calls } = sent;
        const failures = await this.readFailures(sent);
        if (!failures)
            return {
                refusedCalls: [],
                isKillRaced: false,
                isRefusedAtSubmission: true
            };
        const outcome: BundleOutcome = {
            refusedCalls: failures.map(({ index }) => calls[index]),
            isKillRaced: false
        };
        for (const { index, error } of failures) {
            // the upload follows the proofs
            if (index >= bundle.proofs.length) {
                outcome.uploadRefusal = error;
                continue;
            }
            const proof = bundle.proofs[index];
            this.logger.info(`dispute: the chain refused a proof (${error})`, {
                forkId: bundle.forkId,
                isKill: "dispute" in proof
            });
            if (!("dispute" in proof)) {
                // the next selection leaves a stale proof out
                if (!STALE_FRAUD_PROOF_RACES.includes(error.name))
                    throw reportFatal(error);
            } else if (KILL_CHAIN_STATE_RACES.includes(error.name))
                outcome.isKillRaced = true;
            else if (LOST_GENESIS_RACES.includes(error.name))
                this.stateManager.storage.disputeFraudProofs.deleteFraudProof(
                    proof.dispute
                );
            else throw reportFatal(error);
        }
        return outcome;
    }

    private encodeProof(
        proof: DisputeFraudProofStruct | FraudProofStruct
    ): string {
        const { interface: manager } =
            this.stateManager.stateChannelManagerContract;
        if ("dispute" in proof)
            return manager.encodeFunctionData("applyDisputeFraudProofs", [
                [proof]
            ]);
        return manager.encodeFunctionData("applyFraudProofs", [
            [proof],
            { channelId: this.stateManager.channelId }
        ]);
    }

    /**
     * Gas limit for a transaction calling the manager with `data`, from its
     * estimate without headroom. A call of a bundle that fails in the
     * estimate does not fail it; lack of gas reverts the whole bundle, so
     * the estimate funds every call. A transaction whose proofs replay no
     * transition gets the chain signer's headroom, as any other send (see
     * GAS_ESTIMATE_HEADROOM_PERCENT for the concurrent-dispute race this
     * protects against). A replaying one gets the manager's replay
     * requirement instead: the state machine refuses a replay unless its full
     * budget is available when the replay starts, but an estimator that
     * reports the gas a run spends (the peer3 hardhat fork) counts only what
     * the transition used, never the unused budget that must be free, and the
     * work before the replay (proof checks, setting the machine's state) can
     * exceed any fixed margin. Adding the requirement covers both, and covers
     * the concurrent-dispute race the headroom is for. A searching estimator
     * (Frontier, geth) already includes the requirement, so there the limit
     * asks for more than needed. The limit is capped at MAX_TRANSACTION_GAS
     * and at the block gas limit: a larger one is never included.
     */
    private async gasLimitFor(
        data: string,
        doesReplay: boolean
    ): Promise<bigint> {
        const estimate = this.estimateGas(data);
        if (!doesReplay) return withGasHeadroom(await estimate);
        let replayGas = this.stateTransitionReplayGas;
        if (!replayGas) {
            replayGas = this.stateTransitionReplayGas =
                this.stateManager.stateChannelManagerContract.getStateTransitionReplayGas();
        }
        const [estimated, required, latestBlock] = await Promise.all([
            estimate,
            replayGas,
            this.stateManager.stateChannelManagerContract.runner?.provider?.getBlock(
                "latest"
            )
        ]);
        let limit = estimated + required;
        const transactionCap = BigInt(config.MAX_TRANSACTION_GAS);
        if (transactionCap < limit) limit = transactionCap;
        const blockGasLimit = latestBlock?.gasLimit;
        if (blockGasLimit !== undefined && blockGasLimit < limit)
            limit = blockGasLimit;
        return limit;
    }

    /**
     * The chain's estimate for this peer calling the manager with `data`,
     * without the chain signer's headroom.
     */
    private async estimateGas(data: string): Promise<bigint> {
        const contract = this.stateManager.stateChannelManagerContract;
        return contract.runner!.provider!.estimateGas({
            to: await contract.getAddress(),
            from: this.stateManager.signerAddress,
            data
        });
    }

    /**
     * The failed calls of `sent`, each with its own contract error; none
     * when the node refused the transaction, or its resend, at submission.
     */
    private async readFailures(
        sent: SentBundle
    ): Promise<CallFailure[] | undefined> {
        if (sent.refusal) return [{ index: 0, error: sent.refusal }];
        const tx = sent.tx;
        if (!tx) return undefined;
        let answer: ethers.TransactionReceipt | CustomEvmError | undefined;
        try {
            // null only for a wait without confirmations
            answer = (await tx.wait())!;
        } catch (error) {
            answer = await this.interpretFailure(
                error,
                sent.bundle,
                sent.calls,
                tx,
                sent.replayGasLimit
            );
        }
        if (!answer) return undefined;
        if (answer instanceof CustomEvmError)
            return [{ index: 0, error: answer }];

        const contract = this.stateManager.stateChannelManagerContract;
        const managerAddress = (await contract.getAddress()).toLowerCase();
        const failures: CallFailure[] = [];
        for (const log of answer.logs) {
            if (log.address.toLowerCase() !== managerAddress) continue;
            const parsed = contract.interface.parseLog(log);
            if (parsed?.name !== "MulticallCallFailed") continue;
            const { failedIndex, failure } = parsed.args;
            const error = tryDecodeCustomError({ data: failure });
            if (!error)
                throw reportFatal(
                    new Error(
                        `dispute - call ${failedIndex} failed without a contract error: ${failure}`
                    )
                );
            failures.push({ index: Number(failedIndex), error });
        }
        return failures;
    }

    /**
     * The chain's answer `error` to the whole transaction: the receipt when a
     * revert of `tx` without a reason was sent again and mined, or the
     * contract error of its only call. Nothing when the node refused the
     * transaction, or that resend, at submission (e.g. the sender cannot pay
     * its fee): nothing landed. A bundle has no other refusal, so anything
     * else is fatal.
     */
    private async interpretFailure(
        error: unknown,
        { forkId }: DisputeBundle,
        calls: readonly string[],
        tx?: ethers.TransactionResponse,
        gasLimit?: bigint
    ): Promise<ethers.TransactionReceipt | CustomEvmError | undefined> {
        if (isRefusedSubmission(error)) {
            this.logger.info(
                "dispute: the node refused the transaction at submission",
                { forkId, error: errorMessage(error) }
            );
            return undefined;
        }
        let refusal: CustomEvmError | undefined;
        let isResendRefused = false;
        const handlers: EvmErrorHandlers = Object.fromEntries(
            CONTRACT_ERROR_NAMES.map((name) => [
                name,
                (customError: CustomEvmError) => {
                    refusal = customError;
                }
            ])
        );
        const handling = await tryHandleEvmError(error, {
            tx,
            gasLimit,
            logger: this.logger,
            forkId,
            signer: this.stateManager.signer,
            handlers,
            onRefusedSubmission: (resendError) => {
                isResendRefused = true;
                this.logger.info(
                    "dispute: the node refused the resend at submission",
                    { forkId, error: errorMessage(resendError) }
                );
            }
        });
        if (isResendRefused) return undefined;
        if (refusal && calls.length === 1) return refusal;
        if (typeof handling !== "boolean") return handling;
        this.logger.error("Error sending a dispute transaction", {
            forkId,
            channelId: this.stateManager.channelId,
            error: errorMessage(refusal ?? error)
        });
        throw reportFatal(refusal ?? error);
    }
}
