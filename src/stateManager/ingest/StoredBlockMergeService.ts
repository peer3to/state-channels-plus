import type StateManager from "../StateManager";
import type AValidationStrategy from "../validationStrategy/AValidationStrategy";
import type { QueuedBlockEntry } from "@/storage/QueueStorage";
import { BlockValidationResult } from "@/types";
import type { BlockRun } from "@/types/blockRun";
import { difference, Logger } from "@/utils";
import { LoggerUtils } from "@/utils/LoggerUtils";

/**
 * Merges an incoming confirmation into a block we already store: admits
 * its relays (`ValidationService.admitRelays`), accumulates new signatures,
 * cuts signers outside the participant union, and re-gossips.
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

    /**
     * The verdict on the entry; undefined when there is none: the block is
     * not held any more, or the entry waits in the paused queue until our
     * dispute's freeze ends and merges then.
     */
    public async tryMergeStoredBlockConfirmation(
        queuedEntry: QueuedBlockEntry,
        strategy: AValidationStrategy
    ): Promise<BlockValidationResult | undefined> {
        const sm = this.stateManager;
        const existingBlock = sm.stateProof.getBlock(queuedEntry.block.hash);
        if (!existingBlock) return undefined;

        // at or below the final point a late signature can still shorten a
        // finalized run: the proof keeps the eligible ones (the block's
        // union or a required hop set) and compacts at once. The proof no
        // longer holds every snapshot a union check here would need, and
        // the relay and stray-signature verdicts stay with blocks above it
        const finalHeight = sm.stateProof.getFinalPoint(
            queuedEntry.block.forkId
        )?.block.height;
        const isAtOrBelowFinalPoint =
            finalHeight !== undefined &&
            queuedEntry.block.height <= finalHeight;
        const union = isAtOrBelowFinalPoint
            ? undefined
            : sm.stateProof.getParticipantsUnion(
                  existingBlock.coordinates,
                  existingBlock.stateSnapshotHash
              );
        const entry =
            union === undefined
                ? queuedEntry
                : await sm.validationService.admitRelays(queuedEntry, union);
        if (!entry) return BlockValidationResult.DISCONNECT;
        // a canonical run: the stored block is the canonical proof's
        const run: BlockRun = { entry };
        const block = entry.block;

        if (block.onChainTimestamp !== undefined) {
            sm.stateProof.setOnChainTimestamp(
                block.hash,
                block.onChainTimestamp
            );
        }

        const normalization =
            await sm.validationService.normalizeConfirmationSignatures(
                run,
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

        if (newSignatures.size === 0)
            return strategy.noNewSignaturesOnExistingBlock(block);
        if (union === undefined) {
            if (sm.blockQueueManager.isHeldWhileFrozen(entry)) return undefined;
            // the proof reports an advance
            sm.stateProof.mergeSignatures(block);
            return strategy.noNewSignaturesOnExistingBlock(block);
        }

        const unexpectedSignatures =
            sm.validationService.getSignaturesOutsideUnion(
                block,
                newSignatures,
                union
            );
        if (unexpectedSignatures.size > 0) {
            this.logger.warn(
                "maybeMergeStoredBlockConfirmation - signers outside the participant union",
                {
                    strategy: strategy.name,
                    block: LoggerUtils.getBlockMetadata(block, sm.stateProof),
                    unexpectedSigners: [...unexpectedSignatures].map(
                        (signature) => block.signatureToAddress(signature)
                    ),
                    participants: union
                }
            );
            // a stored block's author is in its union: only confirmation
            // signatures are unexpected here
            const validationResult =
                await strategy.notAllSingersAreParticipants(
                    run,
                    unexpectedSignatures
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

        if (sm.blockQueueManager.isHeldWhileFrozen(entry)) return undefined;

        // what is merged and relayed is what the proof admits: the stored
        // block's author and confirmation signatures, then only the
        // incoming signatures of signers it lacks (another signature of an
        // admitted signer is double-signing evidence only). A copy, so it
        // stays relayable when the merge compacts the stored block away
        const merged = existingBlock
            .authorSignedCopy()
            .expandSignatures(existingBlock.confirmationSignatures)
            .expandSignatures(block.confirmationSignatures);
        // the proof reports the finality advance of the merge itself; the
        // union is the one read before the merge, which can compact the
        // block's predecessor away
        return strategy.goodNewSignaturesOnExistingBlock(merged, union);
    }
}
