// @spec-test-coverage-ignore: an older own view captured while it is still the peer's final point, for older-dispute declarations under pruning
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import type { ForkId, Hash } from "@/types/types";
import { Codec, Type } from "@/utils";
import type { MessageBlockStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import type { DisputeAuditingDataStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import type { StateProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";
import { expect } from "chai";
import { ZeroHash } from "ethers";

/**
 * `peerIndex`'s own proof and auditing data through `height`, captured
 * while `height` is still its final point: the maintained proof keeps no
 * history below the final point, so an older view must be taken before
 * finality moves on (a peer that wants to claim it later keeps it itself).
 */
export async function captureOwnViewAtFinalPoint(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId,
    height: number
): Promise<{
    stateProof: StateProofStruct;
    auditingData: DisputeAuditingDataStruct;
}> {
    const { encodedStateProof, encodedAuditingData } = await h
        .control(h.getPeer(peerIndex))
        .dispute.buildOwnAuditingData(forkId, height)
        .request();
    return {
        stateProof: Codec.decode(encodedStateProof, Type.StateProof),
        auditingData: Codec.decode(
            encodedAuditingData,
            Type.DisputeAuditingData
        )
    };
}

/**
 * `auditingData` with its inbound run extended to the chain's current
 * inbound head: the run from the latest state's inbound head (exclusive) up
 * to the chain head, walked back through `peerIndex`'s stored inbound
 * blocks. The captured run must be a prefix of it.
 */
export async function withInboundRunToChainHead(
    h: MathPeerTestHarness,
    peerIndex: number,
    auditingData: DisputeAuditingDataStruct
): Promise<DisputeAuditingDataStruct> {
    const lower = String(
        auditingData.latestStateSnapshot.snapshotData
            .latestInboundMessageBlockHash
    );
    const { latestInboundMessageBlockHash: head } =
        await h.channelManager.getChannelBalance(h.channelId);
    const run: MessageBlockStruct[] = [];
    let cursor = String(head);
    while (cursor !== lower && cursor !== ZeroHash) {
        const stored = await h
            .control(h.getPeer(peerIndex))
            .query.getInboundMessageBlock(cursor as Hash)
            .request();
        if (!stored) throw new Error(`inbound block ${cursor} is not stored`);
        const block = Codec.decode(
            stored.encodedMessageBlock,
            Type.MessageBlock
        );
        run.unshift(block);
        cursor = String(block.previousBlockHash);
    }
    expect(cursor, "the run reaches the latest state's inbound head").to.equal(
        lower
    );
    const captured = auditingData.inboundMessageBlocks.map((block) =>
        Codec.encode(block, Type.MessageBlock)
    );
    expect(
        run
            .slice(0, captured.length)
            .map((block) => Codec.encode(block, Type.MessageBlock)),
        "the captured run is a prefix of the run to the chain head"
    ).to.deep.equal(captured);
    return { ...auditingData, inboundMessageBlocks: run };
}
