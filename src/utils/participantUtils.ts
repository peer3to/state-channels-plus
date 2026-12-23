import { getChecksumAddress } from "./address";
import { Codec, Type } from "./Codec";
import { difference, union } from "./set";
import type { StateSnapshot } from "@/models";
import { Address, Bytes, ChannelId } from "@/types/types";
import { StateChannelManagerInterface } from "@typechain-types";
import type { MessageBlockStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import { id } from "ethers";

export async function getActiveParticipants(
    contract: StateChannelManagerInterface,
    channelId: ChannelId
): Promise<Set<Address>> {
    const snapshotParticipants = new Set(
        await contract.getSnapshotParticipants(channelId)
    );
    const pendingParticipants = new Set(
        await contract.getPendingParticipants(channelId)
    );
    const slashedParticipants = new Set(
        await contract.getOnChainSlashedParticipants(channelId)
    );

    return difference(
        union(snapshotParticipants, pendingParticipants),
        slashedParticipants
    );
}

export const MESSAGE_TYPE_JOIN = id("JOIN_CHANNEL_MESSAGE");
export const MESSAGE_TYPE_EXIT = id("EXIT_CHANNEL_MESSAGE");

/** The participants of the JOIN messages in `messageBlocks` (a top-up names a participant already in the set). */
export function getJoiners(messageBlocks: MessageBlockStruct[]): Address[] {
    const joiners: Address[] = [];
    for (const messageBlock of messageBlocks)
        for (const message of messageBlock.messages) {
            if (message.messageType !== MESSAGE_TYPE_JOIN) continue;
            const join = Codec.decode(message.data as Bytes, Type.JoinChannel);
            joiners.push(getChecksumAddress(join.participant) as Address);
        }
    return joiners;
}

/** The previous and resulting participants of a block, checksummed, each once. */
export function getParticipantsUnion(
    previous?: StateSnapshot,
    resulting?: StateSnapshot
): Address[] {
    const participants = new Set<Address>();
    for (const snapshot of [previous, resulting])
        for (const participant of snapshot?.snapshotData.participants ?? [])
            participants.add(getChecksumAddress(participant));
    return [...participants];
}
