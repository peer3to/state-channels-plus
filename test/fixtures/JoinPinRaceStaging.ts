// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import Clock from "@/Clock";
import StateSnapshot from "@/models/StateSnapshot";
import type { PreparedJoinChannelConfirmation } from "@/rpc/network/services/joinChannel/JoinChannelService";
import { SignatureUtils } from "@/utils";
import {
    countJoinSignatureRequests,
    moveChainSnapshot
} from "@test/fixtures/JoinSnapshotRetryStaging";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { suppressTimeoutChecks } from "@test/fixtures/OlderDisputeStaging";
import type { TestPeer } from "@test/harness/core/types";
import { rejectionOf } from "@test/utils/rejectionOf";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

/** The three participants that countersign the joiner's collection. */
const MEMBER_INDICES = [0, 1, 2];

/**
 * A synced joiner collects its join while a snapshot post lands after it
 * pinned the snapshot and before any countersigner reads the chain: the
 * collection is held at its threshold read, the participants move the chain
 * snapshot, then the collection continues. `requests` counts the signature
 * requests each member got.
 */
export async function collectAcrossSnapshotMove(h: MathPeerTestHarness) {
    const joiner = await h.scenario.syncSpectator();
    const pinnedSnapshotHash = String(
        StateSnapshot.from(await h.channelManager.getStateSnapshot(h.channelId))
            .hash
    );
    await countJoinSignatureRequests(h, MEMBER_INDICES);
    const stub = h.control(joiner).stub;
    await stub.holdJoinThresholdRead().request();
    const { collecting } = await startCollection(h, joiner);
    let movedSnapshotHash: string;
    try {
        await waitFor(
            async () =>
                (await stub.getJoinThresholdReadEntered().request()) === 1,
            h.event.protocolEventTimeoutMs()
        );
        movedSnapshotHash = await moveChainSnapshot(h);
    } finally {
        await stub.releaseJoinThresholdRead().request();
    }
    return {
        pinnedSnapshotHash,
        movedSnapshotHash,
        prepared: await collecting,
        requests: await readSignatureRequests(h)
    };
}

/**
 * A synced joiner collects its join after a snapshot post while one member
 * still reads the snapshot of the block before it. The member's view catches
 * up once the joiner asked it again, so its first answer was for the older
 * snapshot.
 */
export async function collectWithMemberBehind(h: MathPeerTestHarness) {
    const joiner = await h.scenario.syncSpectator();
    const { behind, movedSnapshotHash, restoreView } =
        await stageMemberBehind(h);
    let collecting: Promise<PreparedJoinChannelConfirmation>;
    try {
        ({ collecting } = await startCollection(h, joiner));
        await waitFor(
            async () => (await readSignatureRequestsOf(h, behind)) > 1,
            h.event.protocolEventTimeoutMs()
        );
    } finally {
        await restoreView();
    }
    return {
        movedSnapshotHash,
        prepared: await collecting,
        requests: await readSignatureRequests(h)
    };
}

/**
 * A synced joiner collects its join while one member's view is a block
 * behind. After the first round another spectator's join lands on chain; the
 * member's view catches up once the collection asked the new pending
 * participant too. `requests` counts what the behind member and that
 * participant were asked.
 */
export async function collectAcrossLandingJoin(h: MathPeerTestHarness) {
    const joiner = await h.scenario.syncSpectator();
    const { peer: landing } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: MEMBER_INDICES,
        minimumBlocks: 0,
        maximumBlocks: 16
    });
    await h.assert.sync.peersInSyncWait();
    const { behind, restoreView } = await stageMemberBehind(h);
    const landingRequests = await countJoinSignatureRequests(h, [
        landing.index
    ]);
    const behindRequests = () => readSignatureRequestsOf(h, behind);
    let collecting: Promise<PreparedJoinChannelConfirmation>;
    try {
        ({ collecting } = await startCollection(h, joiner));
        await waitFor(
            async () => (await behindRequests()) > 0,
            h.event.protocolEventTimeoutMs()
        );
        // signed with the members' keys: a collection of its own would wait
        // for the member that is behind too
        await h.join.submitPreparedForceInboundJoinWait(
            {
                participant: landing.address,
                participantSigner: landing.signer,
                prepared: await h.join.buildJoinChannelConfirmation({
                    joiner: landing,
                    channelId: h.channelId
                }),
                isTopUp: false,
                submissionPeerIndex: landing.index
            },
            { observePeerIndices: MEMBER_INDICES }
        );
        await waitFor(
            async () => (await landingRequests()) > 0,
            h.event.protocolEventTimeoutMs()
        );
    } finally {
        await restoreView();
    }
    return {
        landing,
        prepared: await collecting,
        requests: {
            behind: await behindRequests(),
            landing: await landingRequests()
        }
    };
}

/**
 * The rejection of a collection while one member's view stays a block behind
 * and, with `failingIndex`, another member refuses to sign. With
 * `fitsOneRoundOnly` the join expires before a second round could end.
 * `requests` counts the requests the behind member got.
 */
export async function rejectCollectionWithMemberBehind(
    h: MathPeerTestHarness,
    {
        failingIndex,
        fitsOneRoundOnly = false,
        maxChannelParticipants
    }: {
        failingIndex?: number;
        fitsOneRoundOnly?: boolean;
        maxChannelParticipants?: number;
    }
) {
    const joiner = await h.scenario.syncSpectator(4, {
        maxChannelParticipants
    });
    const { behind, restoreView } = await stageMemberBehind(h);
    try {
        if (failingIndex !== undefined)
            await h
                .control(h.getPeer(failingIndex))
                .stub.stubFailJoinSignatureRequests()
                .request();
        const { collecting } = await startCollection(
            h,
            joiner,
            fitsOneRoundOnly
                ? await h.execOnHost(h.getPeer(joiner.index), (sm, _args, m) =>
                      // the host's own clock, which ends the retries
                      Math.floor(
                          m.Clock.getTimeInSeconds() +
                              m.Clock.getBlockSpanMs(1) / 1000 +
                              sm.timeConfig.agreementTime
                      )
                  )
                : undefined
        );
        return {
            error: (await rejectionOf(collecting)) as Error,
            behindAddress: behind.address,
            requests: await readSignatureRequestsOf(h, behind)
        };
    } finally {
        await restoreView();
    }
}

/** Every member, and no one else, countersigned the join for the pinned snapshot. */
export function expectCountersignedByMembers(
    h: MathPeerTestHarness,
    prepared: PreparedJoinChannelConfirmation
): void {
    expectCountersignedBy(
        prepared,
        MEMBER_INDICES.map((index) => h.getPeer(index).address)
    );
}

/** Every one of `signers`, and no one else, countersigned the join for the pinned snapshot. */
export function expectCountersignedBy(
    { confirmation, expectedSnapshotHash }: PreparedJoinChannelConfirmation,
    signers: string[]
): void {
    expect(
        confirmation.signatures.map((signature) =>
            SignatureUtils.getJoinCountersigner(
                String(confirmation.signedJoinChannel.encodedJoinChannel),
                expectedSnapshotHash,
                String(signature)
            )
        )
    ).to.have.members(signers);
}

/** One member's snapshot reads stay a block behind until `restoreView`. */
async function stageMemberBehind(h: MathPeerTestHarness) {
    // nobody authors while the rounds run: that idle time must open no
    // participant timeout
    await suppressTimeoutChecks(
        h,
        h.peers.map(({ index }) => index)
    );
    const behind = h.getPeer(MEMBER_INDICES[0]);
    const movedSnapshotHash = await moveChainSnapshot(h);
    await countJoinSignatureRequests(h, MEMBER_INDICES);
    const reads = await h.chainReads.observe(behind.index, "getStateSnapshot");
    await h.chainReads.serveChainReadsBefore(
        behind.index,
        "getStateSnapshot",
        "StateSnapshotUpdated"
    );
    return {
        behind,
        movedSnapshotHash,
        restoreView: () => reads.restore()
    };
}

/** Starts the joiner's collection; the result is wrapped, so the call returns before it settles. */
async function startCollection(
    h: MathPeerTestHarness,
    joiner: TestPeer,
    deadline?: number
): Promise<{ collecting: Promise<PreparedJoinChannelConfirmation> }> {
    const deadlineTimestamp = BigInt(
        deadline ?? (await Clock.getBlockchainTime()).timestamp + 120
    );
    const collecting =
        joiner.p2pInstance.p2pSigner.collectJoinChannelConfirmation({
            participant: joiner.address,
            channelId: h.channelId,
            balance: { amount: 500n, data: "0x00" },
            deadlineTimestamp
        });
    // awaited by the caller; keep an early rejection from going unhandled meanwhile
    collecting.catch(() => undefined);
    return { collecting };
}

function readSignatureRequests(h: MathPeerTestHarness): Promise<number[]> {
    return Promise.all(
        MEMBER_INDICES.map((index) =>
            readSignatureRequestsOf(h, h.getPeer(index))
        )
    );
}

function readSignatureRequestsOf(
    h: MathPeerTestHarness,
    member: TestPeer
): Promise<number> {
    return h.control(member).stub.getJoinSignatureRequestCount().request();
}
