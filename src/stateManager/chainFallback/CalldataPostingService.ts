import type StateManager from "../StateManager";
import Clock from "@/Clock";

import { timeoutWaitTime } from "@/types";
import { Hash } from "@/types/types";
import { DetachedPromises, Logger } from "@/utils";
import {
    tryDecodeCustomError,
    tryHandleEvmError
} from "@/utils/evmErrorHandler";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { TransactionResponse } from "ethers";

/**
 * Posts my authored block's calldata on-chain when not everyone signed it, so
 * the writer's turn is provably taken and no peer can time me out.
 */
export default class CalldataPostingService {
    private readonly logger: Logger;

    constructor(
        private readonly stateManager: StateManager,
        logger: Logger
    ) {
        this.logger = logger.child({ component: "CalldataPosting" });
    }

    /**
     * The proof owner decides first: a block that is pruned, of a fork no
     * longer active, or at or below the final point needs no post. A
     * retained block above the final point has its predecessor (the previous
     * tail block or the final block, block zero at the genesis) for the
     * timing.
     */
    public maybePostBlockOnChain(blockHash: Hash): void {
        const sm = this.stateManager;
        const stateProof = sm.stateProof;
        // Retrieve the latest version of the block from storage (with all collected signatures)
        const block = stateProof.getBlock(blockHash);
        if (!block || !sm.isActiveFork(block.forkId)) return;
        const final = stateProof.getFinalPoint(block.forkId);
        if (!final) return;
        if (block.height <= final.block.height) return;
        // If not everyone has signed, do the on-chain post
        const participants = stateProof.getParticipantsUnion(
            block.coordinates,
            block.stateSnapshotHash
        );

        // TODO - this can be race conditioned and we could be granted extra time, but we don't care to check that on-chain and will assume we're not granted extra time for this
        const previousRelevantTimestamp = stateProof
            .getPrevious(block.coordinates)
            .block?.getRelevantTimestamp(block.author);
        if (previousRelevantTimestamp === undefined)
            throw new Error(
                `CalldataPosting - block ${block.height} of fork ${block.forkId} is above the final point without its predecessor`
            );

        if (!block.didEveryoneSign(participants)) {
            sm.p2pEventHooks.onPostingCalldata?.();

            const maxTimestamp =
                previousRelevantTimestamp +
                timeoutWaitTime(sm.timeConfig, block.height);

            const blockMetadata = LoggerUtils.getBlockMetadata(
                block,
                stateProof
            );
            const currentTime = Clock.getTimeInSeconds();
            this.logger.info(
                `Posting block calldata on-chain #${blockMetadata.blockHeight}`,
                {
                    block: blockMetadata,
                    maxTimestamp,
                    currentTime
                }
            );

            let txResponse: TransactionResponse;
            const txResponsePromise = sm.stateChannelManagerContract
                .postBlockCalldata(block.signedBlock, maxTimestamp)
                .then((tx) => {
                    txResponse = tx;
                    // The outer operation owns receipt recovery before collection.
                    return txResponse.wait();
                })
                .catch(async (error) => {
                    const success = await tryHandleEvmError(error, {
                        logger: this.logger,
                        signer: sm.signer,
                        tx: txResponse!,
                        handlers: {
                            RaceConditionBlockCalldataTimestampTooLate:
                                async () => {
                                    const localErrorTimestamp =
                                        Clock.getTimeInSeconds();
                                    const currentOnChainTimestamp =
                                        await Clock.getBlockchainTime();
                                    this.logger.warn(
                                        "RaceConditionBlockCalldataTimestampTooLate",
                                        {
                                            localErrorTimestamp,
                                            maxTimestamp,
                                            currentOnChainTimestamp,
                                            previousRelevantTimestamp,
                                            block: blockMetadata
                                        }
                                    );
                                }
                        }
                    });
                    //
                    if (success) return;
                    const custom = tryDecodeCustomError(error);
                    this.logger.error(
                        "Posting block calldata ERROR",
                        custom, // tryHandleEvmError already logged the custom error if not null
                        error
                    );
                });
            DetachedPromises.collect(txResponsePromise);
        }
    }
}
