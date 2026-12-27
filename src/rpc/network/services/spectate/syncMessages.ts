import { SyncPayload } from "@/types";
import { Bytes, ChannelId, ForkId } from "@/types/types";
import { config } from "@/utils/config";
import { dataLength } from "ethers";

/** A sync request: the target the requester asks its peer to prove. */
export interface SyncRequest {
    channelId: ChannelId;
    forkId?: ForkId;
    blockHeight?: number;
}

/** The responder is still in its own initial sync and cannot prove a state yet. */
export const RESPONDER_SYNCING = { isResponderSyncing: true } as const;

/**
 * The answer to a sync request: the encoded sync payload, or a note that the
 * responder is still in its own initial sync and cannot prove a state yet.
 */
export type SpectateResponse =
    | { encodedSyncPayload: Bytes }
    | typeof RESPONDER_SYNCING;

/**
 * Why an encoded sync payload is refused for its size alone, undefined when
 * it is within the limit. Throws on a value that is no bytes.
 */
export function findAnswerSizeViolation(
    encodedSyncPayload: Bytes
): string | undefined {
    const bytes = dataLength(encodedSyncPayload);
    return bytes > config.MAX_SYNC_ANSWER_BYTES
        ? `the answer is ${bytes} bytes, above ${config.MAX_SYNC_ANSWER_BYTES}`
        : undefined;
}

/** A malformed answer is no syncing note: the payload check rejects it. */
export function isResponderSyncingResponse(
    response: SpectateResponse | SyncPayload | undefined
): response is typeof RESPONDER_SYNCING {
    return (
        (response as { isResponderSyncing?: unknown } | null)
            ?.isResponderSyncing === true
    );
}
