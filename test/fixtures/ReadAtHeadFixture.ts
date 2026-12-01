// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import { fundForGas, randomAddress } from "../factory";
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { waitFor } from "@test/utils/waitFor";

type Harness = MathPeerTestHarness;

/** A started two-peer channel whose peer 0 counts its nodes' eth_blockNumber requests. */
type CountingChannel = {
    reads: ReturnType<Harness["control"]>["chainReads"];
    /** Mines one block with a normal transaction; its number. */
    mine: () => Promise<number>;
    /** Until the serving node of peer 0 pushed the head `block` or later. */
    untilPushed: (block: number) => Promise<void>;
    /** The eth_blockNumber requests counted so far. */
    requests: () => Promise<number>;
};

async function startCounting(h: Harness): Promise<CountingChannel> {
    await h.lifecycle.start(2, 0);
    const peer = h.getPeer(0);
    const reads = h.control(peer).chainReads;
    await reads.countBlockNumberRequests().request();
    const mine = async () => {
        const signer = h.getPeer(1).p2pInstance.chainSigner;
        await fundForGas(signer, randomAddress());
        return await signer.provider!.getBlockNumber();
    };
    const untilPushed = (block: number) =>
        waitFor(async () => {
            const head = await reads.servingNodeHead().request();
            return head !== null && head >= block;
        });
    const requests = () => reads.getBlockNumberRequestCount().request();
    return { reads, mine, untilPushed, requests };
}

/** Runs `use` on a counting channel and restores the counting afterwards. */
async function withCounting(
    h: Harness,
    use: (channel: CountingChannel) => Promise<void>
): Promise<void> {
    const channel = await startCounting(h);
    try {
        await use(channel);
    } finally {
        await channel.reads.restoreBlockNumberCount().request();
    }
}

/** A read at the head uses the head the serving node pushed and sends no eth_blockNumber. */
export async function readsAtPushedHeadAsksNoNode(h: Harness) {
    let observed!: { head: number; block: number; requests: number };
    await withCounting(h, async ({ reads, mine, untilPushed, requests }) => {
        const block = await mine();
        await untilPushed(block);
        const before = await requests();
        const head = await reads.readAtHead().request();
        observed = { head, block, requests: (await requests()) - before };
    });
    return observed;
}

/** A read right after the serving node's socket ended asks the node once; a second one, with still no push, asks again. */
export async function readsAfterSocketEndAskNode(h: Harness) {
    let observed!: {
        /** eth_blockNumber requests one plain node ask sends. */
        perAsk: number;
        pushedBefore: number | null;
        pushedAfter: number | null;
        first: number;
        second: number;
        requests: number[];
    };
    await withCounting(h, async ({ reads, mine, untilPushed, requests }) => {
        const block = await mine();
        await untilPushed(block);
        const pushedBefore = await reads.servingNodeHead().request();
        const beforeAsk = await requests();
        await reads.askNodeHead().request();
        const perAsk = (await requests()) - beforeAsk;
        await reads.endServingSocket().request();
        // the provider noticed the loss
        await waitFor(
            async () => (await reads.servingNodeHead().request()) === null
        );
        const base = await requests();
        const first = await reads.readAtHead().request();
        const afterFirst = await requests();
        const second = await reads.readAtHead().request();
        const afterSecond = await requests();
        observed = {
            perAsk,
            pushedBefore,
            pushedAfter: await reads.servingNodeHead().request(),
            first,
            second,
            requests: [afterFirst - base, afterSecond - afterFirst]
        };
    });
    return observed;
}

/** `atLeast` above the pushed head asks the node once; at or below it asks nothing. */
export async function readsWithAtLeastAskNodeOnlyBelowIt(h: Harness) {
    let observed!: {
        perAsk: number;
        head: number;
        above: number;
        atOrBelow: number;
    };
    await withCounting(h, async ({ reads, mine, untilPushed, requests }) => {
        const block = await mine();
        await untilPushed(block);
        const pushed = (await reads.servingNodeHead().request())!;
        const beforeAsk = await requests();
        await reads.askNodeHead().request();
        const perAsk = (await requests()) - beforeAsk;
        const base = await requests();
        await reads.readAtHead(pushed).request();
        const atOrBelow = (await requests()) - base;
        await reads.readAtHead(pushed + 1).request();
        observed = {
            perAsk,
            head: pushed,
            atOrBelow,
            above: (await requests()) - base - atOrBelow
        };
    });
    return observed;
}

/** A read that must reach the next block returns after it without a request loop. */
export async function readsReachingNextBlockDoNotLoop(h: Harness) {
    let observed!: { reached: number; target: number; requests: number };
    await withCounting(h, async ({ reads, mine, untilPushed, requests }) => {
        const block = await mine();
        await untilPushed(block);
        const target = block + 1;
        const base = await requests();
        const reaching = reads.readAtHeadReaching(target).request();
        await mine();
        const reached = await reaching;
        observed = { reached, target, requests: (await requests()) - base };
    });
    return observed;
}

/** A peer whose chain view lags reads at its pinned block, not at the head its serving node pushed; once released it reads the pushed head again. */
export async function readsAtLaggedHeadAskTheNode(h: Harness) {
    let observed!: {
        pinned: number;
        mined: number;
        laggedRead: number;
        released: number;
        minedAfterRelease: number;
        requestsAfterRelease: number;
    };
    await withCounting(h, async ({ reads, mine, untilPushed, requests }) => {
        const lag = await h.rpcStub.lagChainView(0, { holdLogs: false });
        try {
            const mined = await mine();
            // the real serving node pushed it; the lagging runtime does not see it
            await waitFor(
                async () =>
                    ((await reads.pushedServingNodeHead().request()) ?? -1) >=
                    mined
            );
            const laggedRead = await reads.readAtHead().request();
            await lag.release();
            const minedAfterRelease = await mine();
            await untilPushed(minedAfterRelease);
            const before = await requests();
            const released = await reads.readAtHead().request();
            observed = {
                pinned: lag.pinnedBlock,
                mined,
                laggedRead,
                released,
                minedAfterRelease,
                requestsAfterRelease: (await requests()) - before
            };
        } finally {
            await lag.release();
        }
    });
    return observed;
}
