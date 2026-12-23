/**
 * How long the peer3 chain takes to make a block. A module of its own with
 * no imports, so the light client's worker bundle can take it without the
 * chain access.
 */
export const CHAIN_BLOCK_TIME_MS = 2_000;

/** The delay of a fixed recheck of a participant timeout. */
export const TIMEOUT_RECHECK_DELAY_MS = 1000;
