import { ChannelId, ForkId, Hash } from "../types/types";
import {
    EARLY_TIMEOUT_RECHECK_REASON,
    MISMATCH_TIMEOUT_RECHECK_REASON
} from "@/stateManager/chainFallback/ParticipantTimeoutService";
import { CustomEvmError, Logger } from "@/utils";
import { TIMEOUT_RECHECK_DELAY_MS } from "@/utils/chainBlockTime";
import { reportFatal } from "@/utils/reportFatal";
import { TimeoutStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { ethers } from "ethers";

/**
 * What the chain's refusal of our upload means for the attempt.
 */
export type UploadRefusal = {
    /** our window was not open: a missing on-chain slash may explain it, else the evidence period closed */
    shouldRefreshSlashes: boolean;
    /** the evidence period closed before our upload landed: the attempt ends */
    hasMissedDeadline: boolean;
    /** the chain refused this signer as a disputer: only our confirmed exit explains it */
    ineligible?: CustomEvmError;
    /** the refused timeout: deleted, the retry builds without it */
    refusedTimeout?: TimeoutStruct;
    /** when and why the timeout's own flow rechecks the refused timeout */
    timeoutRecheck?: { delayMs: number; reason: string };
    /** the chain's inbound head moved past our anchor: retry from it */
    inboundRetry?: { chainHead: Hash; anchor: Hash };
};

/**
 * Interprets the contract error the chain refused our dispute upload with,
 * sent alone or as the last call of a bundle. An error not covered here, a
 * refusal after which our dispute cannot be submitted, and a refusal an
 * honest peer never gets are thrown: fatal.
 */
export function interpretUploadRefusal(
    error: CustomEvmError,
    context: {
        forkId: ForkId;
        channelId: ChannelId;
        logger: Logger;
        submittedTimeout: TimeoutStruct;
        refusedInboundHead: Hash | undefined;
    }
): UploadRefusal {
    const { forkId, channelId, logger, submittedTimeout } = context;
    const refusal: UploadRefusal = {
        shouldRefreshSlashes: false,
        hasMissedDeadline: false
    };
    // A timeout refusal names our submitted timeout; for an upload without
    // one the chain contradicts our input.
    const refuseTimeout = (): void => {
        if (submittedTimeout.participant === ethers.ZeroAddress)
            throw reportFatal(error);
        refusal.refusedTimeout = submittedTimeout;
    };
    switch (error.name) {
        case "RaceConditionDisputeWindowNotOpen":
            refusal.shouldRefreshSlashes = true;
            break;
        // a slash our dispute lists is not on chain: a proof of its bundle
        // was refused. The retry reads the chain's slash set again and builds
        // from it
        case "RaceConditionOnChainSlashes":
            break;
        // the chain no longer counts this signer as a participant or
        // pending participant: the attempt decides from our role
        case "ErrorCantParticipateInDispute":
            logger.info("dispute: signer cannot participate in dispute", {
                forkId,
                channelId
            });
            refusal.ineligible = error;
            break;
        // the timeout is too early: its own flow rechecks it, and the
        // retry builds without it
        case "RaceConditionDisputeTimeoutNotMinTimestamp": {
            refuseTimeout();
            const [minimum, current] = error.errorDescription.args;
            refusal.timeoutRecheck = {
                delayMs: Math.max(
                    TIMEOUT_RECHECK_DELAY_MS,
                    (Number(minimum) - Number(current)) * 1000
                ),
                reason: EARLY_TIMEOUT_RECHECK_REASON
            };
            break;
        }
        // the predecessor's posting state moved the deadline -> drop the
        // refused claim; the recheck rebuilds it from current evidence, and
        // the retry builds without it
        case "RaceConditionDisputeTimeoutPreviousBlockProducerPostedCalldataMismatch":
            refuseTimeout();
            refusal.timeoutRecheck = {
                delayMs: TIMEOUT_RECHECK_DELAY_MS,
                reason: MISMATCH_TIMEOUT_RECHECK_REASON
            };
            break;
        // the writer posted first -> the timeout no longer applies: drop
        // it, and the retry builds without it
        case "RaceConditionDisputeTimeoutCalldataPosted":
            refuseTimeout();
            break;
        // the window predates the timeout's deadline: drop the refused
        // timeout so the retry adds our view and its proofs without it
        case "RaceConditionDisputeTimeoutWindowCreatedTooEarly":
            refuseTimeout();
            logger.info(
                "dispute: existing window predates timeout deadline; retrying without the timeout",
                { forkId, channelId }
            );
            break;
        // the chain inbound head moved past our anchor (a join landed after
        // construction, or our inbound store lags): the marker rolls back
        // and we retry from the chain's head
        case "RaceConditionDisputeInboundNotLatest": {
            const [chainHead, anchor] = error.errorDescription.args;
            if (
                chainHead === anchor ||
                chainHead === context.refusedInboundHead
            )
                throw reportFatal(error);
            refusal.inboundRetry = { chainHead, anchor };
            break;
        }
        // the evidence period closed before our evidence landed: the
        // attempt decides whether it was required
        case "RaceConditionDisputeEvidencePeriodExpired":
            refusal.hasMissedDeadline = true;
            break;
        default:
            logger.error("Error uploading dispute", {
                forkId,
                channelId,
                error: error.message
            });
            throw reportFatal(error);
    }
    return refusal;
}
