import type { StateSnapshot } from "@/models";
import type EventSyncService from "@/stateManager/eventSync/EventSyncService";
import type { Address, Bytes, Hash } from "@/types/types";
import { Codec, Type } from "@/utils";
import type { MessageBlockStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import { getAddress, id } from "ethers";

const MESSAGE_TYPE_JOIN = id("JOIN_CHANNEL_MESSAGE");

/** The participants of the JOIN messages in `inboundMessageBlocks`. */
export function getJoiners(
    inboundMessageBlocks: MessageBlockStruct[]
): Address[] {
    const joiners: Address[] = [];
    for (const messageBlock of inboundMessageBlocks)
        for (const message of messageBlock.messages) {
            if (message.messageType !== MESSAGE_TYPE_JOIN) continue;
            const join = Codec.decode(message.data as Bytes, Type.JoinChannel);
            joiners.push(getAddress(String(join.participant)) as Address);
        }
    return joiners;
}

/**
 * The signers the chain counts for one hop: the start's and the end's
 * participants plus every joiner whose JOIN the hop consumes. Undefined
 * when the consumed run is missing after event recovery, or, with
 * `heldRunOnly`, when local storage does not hold it (no chain call).
 */
export async function getHopSigners(
    eventSyncService: EventSyncService,
    start: StateSnapshot,
    end: StateSnapshot,
    options?: { heldRunOnly?: boolean }
): Promise<Set<Address> | undefined> {
    const upper = end.snapshotData.latestInboundMessageBlockHash as Hash;
    const lower = start.snapshotData.latestInboundMessageBlockHash as Hash;
    const consumedRun =
        upper === lower
            ? []
            : options?.heldRunOnly
              ? eventSyncService.getHeldInboundRun(upper, lower)
              : await eventSyncService.loadSynchronizedInboundRun(
                    upper,
                    lower,
                    start.timestamp
                );
    if (!consumedRun) return undefined;
    return new Set<Address>([
        ...(start.snapshotData.participants as Address[]),
        ...(end.snapshotData.participants as Address[]),
        ...getJoiners(consumedRun)
    ]);
}
