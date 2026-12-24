// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import Clock from "@/Clock";
import StateSnapshot from "@/models/StateSnapshot";
import { Codec, SignatureUtils, Type } from "@/utils";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import type { TestPeer } from "@test/harness/core/types";
import { expectDecodedError } from "@test/test_utils/customErrorAssertions";
import { rejectionOf } from "@test/utils/rejectionOf";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

/** A member's own join with the other members' countersignatures for the snapshot it was collected on. */
export type PresignedJoin = {
    encodedJoinChannel: string;
    joinSignature: string;
    /** Each other member's address and its countersignature. */
    countersignatures: Map<string, string>;
    pinnedSnapshotHash: string;
    pinnedForkId: string;
};

/**
 * `member`, while in the channel, signs its own join with a deadline a day
 * away and gets every other peer's countersignature for the snapshot the
 * chain shows now.
 */
export async function presignOwnJoinWhileMember(
    h: MathPeerTestHarness,
    member: TestPeer
): Promise<PresignedJoin> {
    const chainTime = await Clock.getBlockchainTime();
    const signed = await SignatureUtils.signJoinChannel(
        {
            participant: member.address,
            channelId: h.channelId,
            balance: { amount: 250n, data: "0x00" },
            deadlineTimestamp: BigInt(chainTime.timestamp + 24 * 3600)
        },
        member.signer
    );
    const encodedJoinChannel = String(signed.encoded);
    const joinSignature = String(signed.signature);
    const snapshot = StateSnapshot.from(
        await h.channelManager.getStateSnapshot(h.channelId)
    );
    const pinnedSnapshotHash = String(snapshot.hash);
    const encodedSignedJoinChannel = String(
        Codec.encode(
            { encodedJoinChannel, signature: joinSignature },
            Type.SignedJoinChannel
        )
    );
    const countersignatures: PresignedJoin["countersignatures"] = new Map();
    for (const peer of h.peers) {
        if (peer.index === member.index) continue;
        countersignatures.set(
            peer.address,
            await h.execOnHost(
                peer,
                async (sm, args) => {
                    const transport =
                        sm.p2pManager.profileManager.getTransportByEvmAddress(
                            args.joiner
                        );
                    if (!transport)
                        throw new Error("Expected connected joiner");
                    const response =
                        await sm.p2pManager.localRpc.joinChannelService.signJoinRequest(
                            transport,
                            args.encodedSignedJoinChannel
                        );
                    if (response.snapshotHash !== args.pinnedSnapshotHash)
                        throw new Error("signed for another snapshot");
                    return String(response.signature);
                },
                {
                    joiner: member.address,
                    encodedSignedJoinChannel,
                    pinnedSnapshotHash
                }
            )
        );
        expect(
            SignatureUtils.getJoinCountersigner(
                encodedJoinChannel,
                pinnedSnapshotHash,
                countersignatures.get(peer.address)!
            )
        ).to.equal(peer.address);
    }
    return {
        encodedJoinChannel,
        joinSignature,
        countersignatures,
        pinnedSnapshotHash,
        pinnedForkId: String(snapshot.forkID)
    };
}

/**
 * `formerMember` is out of the channel and submits the join it had
 * countersigned while it was in: once with the snapshot the chain shows now,
 * once with the pins the countersignatures were given for. The chain refuses
 * both.
 */
export async function assertPresignedJoinAdmitsNoOne(
    h: MathPeerTestHarness,
    formerMember: TestPeer,
    presigned: PresignedJoin
): Promise<void> {
    const threshold = await h.channelManager.getOnChainThresholdSet(
        h.channelId
    );
    expect(threshold).to.not.include(formerMember.address);
    const confirmation = {
        signedJoinChannel: {
            encodedJoinChannel: presigned.encodedJoinChannel,
            signature: presigned.joinSignature
        },
        signatures: threshold.map((address) => {
            const signature = presigned.countersignatures.get(address);
            if (!signature)
                throw new Error(`no countersignature from ${address}`);
            return signature;
        })
    };
    const current = StateSnapshot.from(
        await h.channelManager.getStateSnapshot(h.channelId)
    );
    expect(current.hash).to.not.equal(presigned.pinnedSnapshotHash);
    const contract = h.channelManager.connect(
        formerMember.p2pInstance.chainSigner
    );
    expectDecodedError(
        await rejectionOf(
            contract.joinChannel.staticCall(
                confirmation,
                current.hash,
                current.forkID
            )
        ),
        "ErrorJoinChannelConfirmationNotThresholdSigned",
        "countersignatures for an earlier snapshot must not admit on the current one"
    );
    const stalePinRefusal = await rejectionOf(
        contract.joinChannel.staticCall(
            confirmation,
            presigned.pinnedSnapshotHash,
            presigned.pinnedForkId
        )
    );
    expectDecodedError(
        stalePinRefusal,
        current.forkID === presigned.pinnedForkId
            ? "RaceConditionJoinChannelSnapshotMismatch"
            : "RaceConditionSnapshotForkMismatch",
        "the pins the countersignatures were given for are stale"
    );
}

/**
 * A member presigns its own join, then leaves by its own exit: the exit
 * snapshot lands on the same fork, and the join countersigned before it
 * admits no one.
 */
export async function assertJoinPresignedBeforeOwnExitAdmitsNoOne(
    h: MathPeerTestHarness
): Promise<void> {
    await h.lifecycle.start(3, 2);
    // the next writer, so its leave needs no other peer's turn first
    const leaver = h.getPeer((await h.query.getNextPeerToWrite()).index);
    const presigned = await presignOwnJoinWhileMember(h, leaver);

    await h.transition.participantLeaveStateTransition({
        leaverIndex: leaver.index
    });
    await waitFor(
        async () =>
            !(
                await h.channelManager.getStateSnapshot(h.channelId)
            ).snapshotData.participants.includes(leaver.address),
        h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
    );
    expect(
        String((await h.channelManager.getStateSnapshot(h.channelId)).forkId)
    ).to.equal(presigned.pinnedForkId);
    await assertPresignedJoinAdmitsNoOne(h, leaver, presigned);
}
