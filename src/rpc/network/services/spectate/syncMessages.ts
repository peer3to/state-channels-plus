import { SyncPayload } from "@/types";
import { Bytes, ChannelId, ForkId } from "@/types/types";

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

/** A malformed answer is no syncing note: the payload check rejects it. */
export function isResponderSyncingResponse(
    response: SpectateResponse | SyncPayload | undefined
): response is typeof RESPONDER_SYNCING {
    return (
        (response as { isResponderSyncing?: unknown } | null)
            ?.isResponderSyncing === true
    );
}
