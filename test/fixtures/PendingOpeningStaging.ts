// @spec-test-coverage-ignore: shared staging for the WaitForSyncStatusGuard unit declarations
import { Block } from "@/models";
import type { Hash } from "@/types/types";
import { Codec, Type } from "@/utils";
import * as factory from "@test/factory";
import { readLiveBlockRetention } from "@test/fixtures/LiveBlockRetentionStaging";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { waitFor } from "@test/utils/waitFor";
import { ethers } from "ethers";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

const EXPIRY_TASK = "opening payload expiry observation";
/** Time is the test input: the opening terms expire after these seconds. */
export const OPENING_WINDOW_SECONDS = 6;

/** The peers of a lobby match, by their role in the negotiation. */
export function lobbyPair(h: MathPeerTestHarness): {
    lower: Peer;
    higher: Peer;
} {
    const [lower, higher] = h.network.lobbyRoleIndices();
    return { lower: h.getPeer(lower), higher: h.getPeer(higher) };
}

/**
 * Prepares the next opening of the matched pair to never land: its terms
 * expire after a few seconds and its submission is parked. The deadline
 * observations wait too, so the test decides when they run.
 */
export async function stubOpeningThatNeverLands(
    h: MathPeerTestHarness
): Promise<{
    /** Waits until both peers signed the opening. */
    waitUntilSigned: () => Promise<void>;
    /** Waits until the chain's time is past the deadline. */
    waitUntilPastDeadline: () => Promise<void>;
    /** Both peers observe the unopened channel in a chain block past the deadline. */
    expire: () => Promise<void>;
    /** Ends every hold; idempotent. */
    release: () => Promise<void>;
}> {
    const { lower, higher } = lobbyPair(h);
    const lowerStub = h.control(lower).stub;
    const higherStub = h.control(higher).stub;
    await lowerStub.stubShortOpeningDeadline(OPENING_WINDOW_SECONDS).request();
    await higherStub.stubLowerOpeningMinimumWindow(1).request();
    await higherStub.stubHoldOpeningSubmission().request();
    for (const stub of [lowerStub, higherStub])
        await stub.stubHoldScheduledTasks(EXPIRY_TASK).request();
    const waitUntilPastDeadline = async () => {
        const deadline = await lowerStub.getShortOpeningDeadline().request();
        if (deadline === null) throw new Error("terms were not shortened");
        await h.event.waitForChainTimeAfter(deadline);
    };
    return {
        waitUntilPastDeadline,
        waitUntilSigned: () =>
            waitFor(
                async () =>
                    (await higherStub
                        .getHeldOpeningSubmissionCount()
                        .request()) === 1,
                h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
            ),
        expire: async () => {
            await waitUntilPastDeadline();
            for (const peer of [higher, lower]) {
                const { stub, query } = h.control(peer);
                await stub
                    .restoreHeldScheduledTasks(EXPIRY_TASK, true)
                    .request();
                await waitFor(
                    async () =>
                        (await query.getNegotiationAttempt().request()) ===
                        null,
                    h.event.protocolEventTimeoutMs()
                );
            }
        },
        release: async () => {
            await higherStub.releaseOpeningSubmission().request();
            for (const stub of [lowerStub, higherStub])
                await stub
                    .restoreHeldScheduledTasks(EXPIRY_TASK, false)
                    .request();
        }
    };
}

/** The live negotiation attempt of `peer`, once it has one. */
export async function waitForAttempt(h: MathPeerTestHarness, peer: Peer) {
    const { query } = h.control(peer);
    await waitFor(
        async () => (await query.getNegotiationAttempt().request()) !== null,
        h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
    );
    const attempt = await query.getNegotiationAttempt().request();
    if (!attempt) throw new Error("negotiation attempt is gone");
    return attempt;
}

/**
 * `sender` signs a block of the unopened `channelId` and sends it to
 * `receiver`. Returns its hash once `receiver` got it.
 */
export async function sendEarlyBlock(
    h: MathPeerTestHarness,
    sender: Peer,
    receiver: Peer,
    channelId: string,
    height: number
): Promise<Hash> {
    const encoded = await factory.buildAndEncodeBlock(sender.signer, {
        header: {
            channelId,
            forkId: ethers.id("fork of an unopened channel"),
            transactionCnt: height,
            participant: sender.address
        }
    });
    const { hash } = Block.fromBlockConfirmation(
        Codec.decode(encoded, Type.BlockConfirmation)
    );
    await h
        .control(sender)
        .byzantine.sendBlockConfirmation(encoded, receiver.address)
        .request();
    await waitFor(async () =>
        (await readLiveBlockRetention(h, receiver)).deliveries.some(
            ({ blockHash }) => blockHash === hash
        )
    );
    return hash as Hash;
}

/** Connects two peers outside a lobby; neither selects a channel. */
export async function connectOutsideLobby(
    h: MathPeerTestHarness,
    first: Peer,
    second: Peer
): Promise<void> {
    // together: a join can wait until the other peer dials
    await Promise.all(
        [first, second].map((peer) =>
            h.execOnHost(
                peer,
                (sm, { key }) => sm.p2pManager.joinDiscoveryKey(key),
                { key: ethers.id("peers outside the lobby") }
            )
        )
    );
    await waitFor(
        async () =>
            (await h
                .control(first)
                .query.isConnectedTo(second.address)
                .request()) &&
            (await h
                .control(second)
                .query.isConnectedTo(first.address)
                .request()),
        h.event.protocolEventTimeoutMs()
    );
}

/** What `peer` holds of `hashes`, and its verdict on `senders`. */
export async function readEarlyBlocks(
    h: MathPeerTestHarness,
    peer: Peer,
    hashes: Hash[],
    senders: Peer[]
) {
    const { query } = h.control(peer);
    const { deliveries, retainedCount } = await readLiveBlockRetention(h, peer);
    return {
        queued: await Promise.all(
            hashes.map((hash) => query.isBlockQueued(hash).request())
        ),
        intakes: hashes.map(
            (hash) =>
                deliveries.find(({ blockHash }) => blockHash === hash)?.intakes
                    .length
        ),
        retainedCount,
        blacklisted: await Promise.all(
            senders.map(({ address }) => query.isBlacklisted(address).request())
        )
    };
}
