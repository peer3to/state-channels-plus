import type { BlockHeight } from "@/types/types";

/**
 * The height of a block or snapshot on its fork: the inbound message height
 * it has consumed, then its block height. Inbound height compares first,
 * block height breaks a tie.
 */
export type ChannelHeight = { inboundHeight: number; height: BlockHeight };

/** Whether `height` is higher than `other` (inbound height first, then block height). */
export function isHigher(height: ChannelHeight, other: ChannelHeight): boolean {
    return (
        height.inboundHeight > other.inboundHeight ||
        (height.inboundHeight === other.inboundHeight &&
            height.height > other.height)
    );
}
