import {
    LightClientSubscriptions,
    type LightClientSubscriptionListener
} from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions";
import type { ProvenBlock } from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/AProvenStateReader";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";
import { expect } from "chai";
import { toBeHex, ZeroHash } from "ethers";

/** The blocks a key's first read is remembered, as the subscriptions keep it. */
const FIRST_READ_WINDOW = 64;

/** A listener of subscriptions that no node opens: no socket exists to call it. */
const unusedListener: LightClientSubscriptionListener = {
    subscribed: () => undefined,
    unsubscribed: () => undefined,
    pushed: () => true,
    resubscribed: () => undefined,
    servesWatch: async () => false
};

function blockAt(number: number): ProvenBlock {
    return {
        number,
        hash: toBeHex(number, 32),
        ethereumBlockHash: ZeroHash,
        stateRoot: ZeroHash
    };
}

function keyOf(index: number): string {
    return toBeHex(index, 32);
}

describe("LightClientSubscriptions repeated keys", function () {
    let subscriptions: LightClientSubscriptions;
    let disposeLogger: () => void;

    beforeEach(function () {
        const { logger } = recordingLogger("warn");
        disposeLogger = () => logger.dispose();
        subscriptions = new LightClientSubscriptions(
            [],
            logger,
            0,
            unusedListener
        );
    });

    afterEach(function () {
        subscriptions.close();
        disposeLogger();
    });

    it("does not watch the first read of a key", function () {
        expect(
            subscriptions.repeatedKeys([keyOf(1)], blockAt(10))
        ).to.deep.equal([]);
    });

    it("watches a key read again at a later block", function () {
        subscriptions.repeatedKeys([keyOf(1)], blockAt(10));

        expect(
            subscriptions.repeatedKeys([keyOf(1)], blockAt(11))
        ).to.deep.equal([keyOf(1)]);
    });

    it("does not watch a key read again at the same block", function () {
        subscriptions.repeatedKeys([keyOf(1)], blockAt(10));

        expect(
            subscriptions.repeatedKeys([keyOf(1)], blockAt(10))
        ).to.deep.equal([]);
        // the same block did not move the first read: a later block still repeats it
        expect(
            subscriptions.repeatedKeys([keyOf(1)], blockAt(11))
        ).to.deep.equal([keyOf(1)]);
    });

    it("does not watch a key read again at an earlier block", function () {
        subscriptions.repeatedKeys([keyOf(1)], blockAt(10));

        expect(
            subscriptions.repeatedKeys([keyOf(1)], blockAt(9))
        ).to.deep.equal([]);
    });

    it("tells a repeated key from a first-read key in one read", function () {
        subscriptions.repeatedKeys([keyOf(1)], blockAt(10));

        expect(
            subscriptions.repeatedKeys([keyOf(2), keyOf(1)], blockAt(11))
        ).to.deep.equal([keyOf(1)]);
        // the new key was a first read at block 11, so block 12 repeats both
        expect(
            subscriptions.repeatedKeys([keyOf(1), keyOf(2)], blockAt(12))
        ).to.deep.equal([keyOf(1), keyOf(2)]);
    });

    it("compares keys without their case", function () {
        subscriptions.repeatedKeys(["0xAB"], blockAt(10));

        expect(subscriptions.repeatedKeys(["0xab"], blockAt(11))).to.deep.equal(
            ["0xab"]
        );
    });

    it("watches a key read again within the window and forgets its first read after it", function () {
        subscriptions.repeatedKeys([keyOf(1), keyOf(2)], blockAt(100));

        expect(
            subscriptions.repeatedKeys(
                [keyOf(1)],
                blockAt(100 + FIRST_READ_WINDOW - 1)
            )
        ).to.deep.equal([keyOf(1)]);
        // the key read at the window's edge is a first read again
        expect(
            subscriptions.repeatedKeys(
                [keyOf(2)],
                blockAt(100 + FIRST_READ_WINDOW)
            )
        ).to.deep.equal([]);
    });

    it("watches no key of a read at a new height over a thousand blocks, and forgets the old reads", function () {
        for (let height = 1; height <= 1000; height++)
            expect(
                subscriptions.repeatedKeys([keyOf(height)], blockAt(height))
            ).to.deep.equal([]);

        // the newest key is remembered, the oldest was forgotten long ago
        expect(
            subscriptions.repeatedKeys([keyOf(1000)], blockAt(1001))
        ).to.deep.equal([keyOf(1000)]);
        expect(
            subscriptions.repeatedKeys([keyOf(1)], blockAt(1001))
        ).to.deep.equal([]);
    });

    it("forgets the first reads when closed", function () {
        subscriptions.repeatedKeys([keyOf(1)], blockAt(10));
        subscriptions.close();

        expect(
            subscriptions.repeatedKeys([keyOf(1)], blockAt(11))
        ).to.deep.equal([]);
    });
});
