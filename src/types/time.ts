import { BlockHeight, Timestamp } from "./types";

export type TimeConfig = {
    p2pTime: Timestamp;
    agreementTime: Timestamp;
    chainFallbackTime: Timestamp;
    evidenceTime: Timestamp;
};

// evidenceTime grace of the first produced block (block one, after block zero); must mirror the on-chain
// firstBlockGrace (DisputeFraudProofFacet._getTimeoutDeadline / FraudProofFacet._hasInvalidTimestamp)
export function firstBlockGrace(
    timeConfig: TimeConfig,
    blockHeight: BlockHeight
): Timestamp {
    return blockHeight === 1 ? timeConfig.evidenceTime : 0;
}

// full window a writer gets before it can be timed out at `blockHeight`
export function timeoutWaitTime(
    timeConfig: TimeConfig,
    blockHeight: BlockHeight
): Timestamp {
    return (
        timeConfig.p2pTime +
        timeConfig.agreementTime +
        timeConfig.chainFallbackTime +
        firstBlockGrace(timeConfig, blockHeight)
    );
}

/**
 * The chain point of the writer at `blockHeight`: `chainFallbackTime` before
 * its deadline, when it must turn to the chain. The deadline runs from
 * `previousTimestamp`.
 */
export function chainPointTimestamp(
    timeConfig: TimeConfig,
    blockHeight: BlockHeight,
    previousTimestamp: Timestamp
): Timestamp {
    return (
        previousTimestamp +
        timeoutWaitTime(timeConfig, blockHeight) -
        timeConfig.chainFallbackTime
    );
}

/**
 * The first second a timeout at `blockHeight` is valid. The writer's deadline
 * runs from `previousTimestamp`, and its last second still belongs to the
 * writer; must mirror the on-chain check (DisputeFraudProofFacet._handleTimeoutTooEarly).
 */
export function earliestTimeoutTimestamp(
    timeConfig: TimeConfig,
    blockHeight: BlockHeight,
    previousTimestamp: Timestamp
): Timestamp {
    return previousTimestamp + timeoutWaitTime(timeConfig, blockHeight) + 1;
}
