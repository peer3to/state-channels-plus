import type StateManager from "../StateManager";
import type AValidationStrategy from "../validationStrategy/AValidationStrategy";
import { hasStraySignatures } from "@/agreementManager/AgreementManager";
import type { QueuedBlockEntry } from "@/storage/QueueStorage";
import { BlockValidationResult } from "@/types";
import { difference, Logger } from "@/utils";
import { LoggerUtils } from "@/utils/LoggerUtils";
import P2pEventHooksUtils from "@/utils/P2pEventHooksUtils";

/**
 * Merges an incoming confirmation into a block we already store: accumulates
 * new signatures, cuts signers outside the participant union, and re-gossips.
 * Scheduled by `BlockQueueManager` when ingest finds the block already stored.
 */
export default class StoredBlockMergeService {
    private readonly logger: Logger;

    constructor(
        private readonly stateManager: StateManager,
        logger: Logger
    ) {
        this.logger = logger.child({ component: "StoredBlockMerge" });
    }

    public async tryMergeStoredBlockConfirmation(
        entry: QueuedBlockEntry,
        strategy: AValidationStrategy
    ): Promise<BlockValidationResult | undefined> {
        const sm = this.stateManager;
        const block = entry.block;
        // the stored proof's own copy: a signature that only a dispute audit
        // stored is still new to it
        const existingBlock = sm.stateProofModule.tailBlock(
            block.forkId,
            block.hash
        );
        if (!existingBlock) return undefined;
        // read with the block: a final point that passes it prunes them
        const previous = sm.stateProofModule.previous(
            block.coordinates
        ).snapshot;
        const resulting = sm.storage.stateSnapshots.getStateSnapshotByHash(
            block.stateSnapshotHash
        );

        if (block.onChainTimestamp !== undefined) {
            sm.stateProofModule.setOnChainTimestamp(
                block.forkId,
                block.hash,
                block.onChainTimestamp
            );
        }

        const normalization =
            await sm.validationService.normalizeConfirmationSignatures(
                entry,
                strategy
            );
        if (normalization !== BlockValidationResult.SUCCESS)
            return normalization;

        const existingSignatures = existingBlock.confirmationSignatures;
        const incomingSignatures = block.confirmationSignatures;
        const newSignatures = difference(
            incomingSignatures,
            existingSignatures
        );

        if (newSignatures.size === 0) {
            return strategy.noNewSignaturesOnExistingBlock(block);
        }

        const admission = await sm.agreementManager.getSignerAdmission(
            block,
            newSignatures,
            previous,
            resulting
        );

        if (hasStraySignatures(admission)) {
            this.logger.warn(
                "maybeMergeStoredBlockConfirmation - signers outside the participant union",
                {
                    strategy: strategy.name,
                    block: LoggerUtils.getBlockMetadata(block, sm.storage),
                    ...LoggerUtils.getSignerAdmissionMetadata(block, admission)
                }
            );
            const participantSnapshots =
                previous && resulting ? { previous, resulting } : undefined;
            const validationResult =
                await strategy.notAllSingersAreParticipants(
                    entry,
                    admission,
                    participantSnapshots
                );
            if (validationResult !== BlockValidationResult.SUCCESS) {
                return validationResult;
            }
            // SUCCESS: the strategy stripped the stray signatures and cut
            // their byzantine sender.
            if (
                difference(block.confirmationSignatures, existingSignatures)
                    .size === 0
            ) {
                return strategy.noNewSignaturesOnExistingBlock(block);
            }
        }

        const validationResult =
            await strategy.goodNewSignaturesOnExistingBlock(block);

        const persisted = sm.stateProofModule.tailBlock(
            block.forkId,
            block.hash
        );
        if (persisted) {
            P2pEventHooksUtils.maybeNotifyBlockFinalized({
                block: persisted,
                participantsUnion: sm.stateProofModule.getParticipantsUnion(
                    persisted.coordinates,
                    persisted.stateSnapshotHash
                ),
                p2pEventHooks: sm.p2pEventHooks,
                logger: this.logger
            });
            // late signatures can move our own final point
            if (persisted.forkId === sm.forkId)
                void sm.stateProofModule.advanceStoredProof(persisted.forkId);
        }

        return validationResult;
    }
}
