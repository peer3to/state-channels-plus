import { Block, StateSnapshot } from "@/models";
import type {
    HeldPoint,
    StateProofModule
} from "@/stateProof/StateProofModule";
import Storage from "@/storage";
import { FraudProofType, toSolidityFraudProofType } from "@/types/sol-enums";
import { Address, Bytes, Hash, Signature } from "@/types/types";
import { Logger } from "@/utils";
import { Codec, FraudStruct } from "@/utils/Codec";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { StateChannelManagerInterface } from "@typechain-types";
import {
    BlockConfirmationStruct,
    MessageBlockStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import {
    BlockDoubleSignProofStruct,
    BlockInvalidStateTransitionProofStruct,
    ConflictingHistoriesProofStruct,
    InvalidTimestampProofStruct,
    WrongGenesisProofStruct,
    ForgedInboundMessageBlockProofStruct
} from "@typechain-types/contracts/V1/types/FraudProofTypes";
import { FraudProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";

// ────────────────────── FRAUD PROOF SERVICE ─────────────────────

/**
 * Service class for handling fraud proof creation and validation
 */
export default class FraudProofService {
    constructor(
        private readonly storage: Storage,
        private readonly logger: Logger,
        private readonly stateChannelManagerContract: StateChannelManagerInterface
    ) {
        this.logger = logger.child({ component: "FraudProofService" });
    }

    /**
     * Create invalid state transition proof: `block` judged from its
     * predecessor - the block it names by previousBlockHash (block zero for
     * block one), that block's resulting snapshot and state. The chain replays from
     * that snapshot. Dispute replay passes its predecessor; live gossip reads
     * it from the proof (`StateProofModule.getReplayPredecessor`).
     */
    createInvalidStateTransitionProof(
        block: Block,
        predecessor: HeldPoint
    ): Hash {
        this.logFraudDetection({
            fraudType: FraudProofType.BlockInvalidStateTransition,
            reason: "Block author is not next leader OR state transition is invalid",
            block
        });

        const proof: BlockInvalidStateTransitionProofStruct = {
            invalidBlock: block.signedBlock,
            previousBlock: predecessor.block.signedBlock,
            previousBlockStateSnapshot: predecessor.snapshot.toStruct(),
            previousStateStateMachineState: predecessor.state
        };

        return this.storeFraudProof([block.signerAddress], {
            type: FraudProofType.BlockInvalidStateTransition,
            struct: proof
        });
    }

    /**
     * `block` judged against its previous block (block zero, without a
     * signature, for block one); none held is an internal failure.
     */
    buildInvalidTimestampProof(
        block: Block,
        previousBlock: Block | undefined
    ): InvalidTimestampProofStruct {
        if (!previousBlock)
            throw new Error(
                `Missing previous block of block ${block.height} of fork ${block.forkId} - cannot build InvalidTimestamp proof`
            );
        let participantSignatureOnPreviousBlock = "0x" as Signature;
        let previousBlockOnChainTimestamp = 0n;
        const authorSignedPrevious = previousBlock.findSignature(block.author);
        if (authorSignedPrevious) {
            participantSignatureOnPreviousBlock = authorSignedPrevious;
        } else if (previousBlock.onChainTimestamp !== undefined) {
            previousBlockOnChainTimestamp = BigInt(
                previousBlock.onChainTimestamp
            );
        }

        return {
            invalidBlock: block.signedBlock,
            previousBlock: previousBlock.signedBlock,
            participantSignatureOnPreviousBlock:
                participantSignatureOnPreviousBlock as Bytes,
            previousBlockOnChainTimestamp
        };
    }

    createInvalidTimestampProof(
        block: Block,
        previousBlock: Block | undefined
    ): Hash {
        this.logFraudDetection({
            fraudType: FraudProofType.InvalidTimestamp,
            reason: "Block timestamp is invalid or inconsistent with previous block",
            block,
            additionalFields: {
                blockTimestamp: block.timestamp
            }
        });

        return this.storeFraudProof([block.signerAddress], {
            type: FraudProofType.InvalidTimestamp,
            struct: this.buildInvalidTimestampProof(block, previousBlock)
        });
    }

    createDoubleSignProof(conflictingBlock: Block, originalBlock: Block): Hash {
        this.logFraudDetection({
            fraudType: FraudProofType.BlockDoubleSign,
            reason: "Participant signed two conflicting blocks at same height",
            block: conflictingBlock,
            additionalFields: {
                participant: originalBlock.signerAddress,
                originalBlockAuthor: originalBlock.author
            }
        });

        const proof: BlockDoubleSignProofStruct = {
            block1: conflictingBlock.signedBlock,
            block2: originalBlock.signedBlock
        };

        return this.storeFraudProof([originalBlock.signerAddress], {
            type: FraudProofType.BlockDoubleSign,
            struct: proof
        });
    }
    /** `block` (block one) against the genesis snapshot of its fork. */
    createWrongGenesisProof(
        block: Block,
        genesisSnapshot: StateSnapshot
    ): Hash {
        this.logFraudDetection({
            fraudType: FraudProofType.WrongGenesis,
            reason: "Block one doesn't link to block zero of the fork genesis",
            block
        });

        const proof: WrongGenesisProofStruct = {
            invalidBlock: block.signedBlock,
            genesisSnapshot: genesisSnapshot.toStruct()
        };

        return this.storeFraudProof([block.signerAddress], {
            type: FraudProofType.WrongGenesis,
            struct: proof
        });
    }

    createForgedInboundMessageBlockProof(
        block: Block,
        messageBlock: MessageBlockStruct
    ): Hash {
        this.logFraudDetection({
            fraudType: FraudProofType.ForgedInboundMessageBlock,
            reason: "Block references invalid or forged inbound message block",
            block
        });

        const proof: ForgedInboundMessageBlockProofStruct = {
            invalidBlock: block.signedBlock,
            forgedInboundMessageBlock: messageBlock
        };

        return this.storeFraudProof([block.signerAddress], {
            type: FraudProofType.ForgedInboundMessageBlock,
            struct: proof
        });
    }

    /**
     * The run `stateProof` retains against `theirRun` as a
     * conflicting-histories proof, with the signers the chain slashes for
     * it. Undefined when the chain slashes nobody or nothing is provable
     * (see buildConflictingHistoriesProof).
     */
    async findConflictingHistories(
        theirRun: Block[],
        stateProof: StateProofModule
    ): Promise<
        | { proof: ConflictingHistoriesProofStruct; slashes: Address[] }
        | undefined
    > {
        const proof = this.buildConflictingHistoriesProof(theirRun, stateProof);
        if (!proof) return undefined;
        const slashes =
            (await this.stateChannelManagerContract.getConflictingHistoriesSigners.staticCall(
                proof
            )) as Address[];
        return slashes.length > 0 ? { proof, slashes } : undefined;
    }

    /** Stores a conflicting-histories proof the chain verified, with the signers it slashes. */
    createConflictingHistoriesProof(
        proof: ConflictingHistoriesProofStruct,
        slashes: Address[]
    ): Hash {
        this.logger.debug("Fraud proof created: ConflictingHistories", {
            slashes
        });
        return this.storeFraudProof(slashes, {
            type: FraudProofType.ConflictingHistories,
            struct: proof
        });
    }

    private logFraudDetection({
        fraudType,
        reason,
        block,
        additionalFields
    }: {
        fraudType: FraudProofType;
        reason: string;
        block: Block;
        additionalFields?: Record<string, any>;
    }): void {
        const fraudTypeName = LoggerUtils.enumToString(
            FraudProofType,
            fraudType
        );
        this.logger.debug(`Fraud proof created: ${fraudTypeName}`, {
            reason,
            blockHeight: block.height,
            blockAuthor: block.author,
            blockHash: block.hash,
            fraudType: fraudTypeName,
            ...additionalFields
        });
    }

    /**
     * The run `stateProof` retains from `theirRun`'s first height against
     * `theirRun`, each cut to the blocks that name the signers of both runs.
     * Undefined when it retains no other block at that height or no signer
     * supports both: a pruned counterpart proves nothing.
     */
    private buildConflictingHistoriesProof(
        theirRun: Block[],
        stateProof: StateProofModule
    ): ConflictingHistoriesProofStruct | undefined {
        const first = theirRun[0];
        const ourRun = first ? getRetainedRun(first, stateProof) : [];
        if (ourRun.length === 0 || ourRun[0].hash === first.hash)
            return undefined;
        const theirSigners = getRunSigners(theirRun);
        const bothSigners = new Set(
            [...getRunSigners(ourRun)].filter((signer) =>
                theirSigners.has(signer)
            )
        );
        if (bothSigners.size === 0) return undefined;
        return {
            historyA: getCoveringPrefix(ourRun, bothSigners),
            historyB: getCoveringPrefix(theirRun, bothSigners)
        };
    }

    private storeFraudProof(
        slashes: Address[],
        proof: { type: FraudProofType; struct: FraudStruct }
    ): Hash {
        const fraudProof: FraudProofStruct = {
            proofType: toSolidityFraudProofType(proof.type),
            slashes,
            encodedProof: Codec.encode(proof.struct, proof.type)
        };

        const proofHash = this.storage.fraudProofs.storeFraudProof(fraudProof);

        return proofHash;
    }
}

/** The block `stateProof` retains at `block`'s height on its fork and the retained blocks linked after it. */
function getRetainedRun(block: Block, stateProof: StateProofModule): Block[] {
    const run: Block[] = [];
    let retained = stateProof.getBlock(block.forkId, block.height);
    while (retained) {
        run.push(retained);
        const next = stateProof.getBlock(block.forkId, retained.height + 1);
        retained = next?.previousBlockHash === retained.hash ? next : undefined;
    }
    return run;
}

/** The authors and confirmation signers the chain accepts on a run's blocks. */
function getRunSigners(run: Block[]): Set<Address> {
    return new Set(run.flatMap((block) => [...block.acceptedSignerAddresses]));
}

/** The shortest prefix of `run` whose signers cover `signers`, as confirmations. */
function getCoveringPrefix(
    run: Block[],
    signers: Set<Address>
): BlockConfirmationStruct[] {
    const remaining = new Set(signers);
    const prefix: BlockConfirmationStruct[] = [];
    for (const block of run) {
        if (remaining.size === 0) break;
        prefix.push(block.blockConfirmationStruct);
        for (const signer of block.acceptedSignerAddresses)
            remaining.delete(signer);
    }
    return prefix;
}
