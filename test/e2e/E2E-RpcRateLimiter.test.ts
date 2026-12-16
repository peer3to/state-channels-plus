import { observationProfile } from "@/rpc/router/RpcRateLimiter";
import { serializeRpc } from "@/rpc/Rpc";
import { PingPongE2EFixture } from "@test/fixtures/PingPongE2EFixture";
import { expect } from "chai";

describe("E2E: RpcRateLimiter", function () {
    let fixture: PingPongE2EFixture;
    const profile = { ...observationProfile, enforceBestEffort: true };

    beforeEach(function () {
        fixture = new PingPongE2EFixture();
    });

    afterEach(async function () {
        await fixture.cleanup();
    });

    it("delivers a best-effort frame exactly at the UTF-8 send bound and drops the larger copy", async function () {
        const nonce = "é".repeat(128);
        const burst = Buffer.byteLength(
            serializeRpc({
                service: "pingService",
                method: "recordPing",
                params: [nonce]
            })
        );
        await fixture.setup(2, {
            ...profile,
            optional: {
                ...profile.optional,
                send: { burst, refill: 1000000 },
                execute: { burst: 1000, refill: 1000 }
            }
        });
        const from = fixture.control(fixture.harness.getPeer(0)).pingService;
        const to = fixture.harness.getPeer(1);
        from.recordPing(nonce).sendOne(to.address);
        from.recordPing(nonce + "a").sendOne(to.address);
        expect(
            await from.getReceivedPingNonces().request(to.address)
        ).to.deep.equal([nonce]);
        expect(
            (await from.getRateCounters().request()).optional.send.dropped
        ).to.equal(1);
    });

    it("refuses an oversized optional receipt while preserving the next reply on the same connection", async function () {
        await fixture.setup(2, {
            ...profile,
            optional: {
                ...profile.optional,
                receive: { burst: 128, refill: 1000 }
            }
        });
        const from = fixture.control(fixture.harness.getPeer(0)).pingService;
        const to = fixture.harness.getPeer(1);
        from.recordPing("r".repeat(128)).sendOne(to.address);
        expect(
            await from.getReceivedPingNonces().request(to.address)
        ).to.deep.equal([]);
        expect(
            (await fixture.control(to).pingService.getRateCounters().request())
                .optional.receive.dropped
        ).to.equal(1);
    });

    it("skips over-budget execution without blocking loopback or a remote request", async function () {
        await fixture.setup(2, {
            ...profile,
            optional: { ...profile.optional, execute: { burst: 1, refill: 1 } }
        });
        const from = fixture.control(fixture.harness.getPeer(0)).pingService;
        const to = fixture.harness.getPeer(1);
        const receiver = fixture.control(to).pingService;
        receiver.recordPing("local").sendOne();
        from.recordPing("remote").sendOne(to.address);
        expect(
            (await from.sum(2, 3, "after").request(to.address)).sum
        ).to.equal(5);
        expect(await receiver.getReceivedPingNonces().request()).to.deep.equal([
            "local"
        ]);
        expect(
            (await receiver.getRateCounters().request()).optional.execute
                .dropped
        ).to.equal(1);
    });

    it("finalizes with all three signatures despite optional drops and over-budget confirmations", async function () {
        const tiny = { burst: 1, refill: 1 };
        await fixture.setup(3, {
            ...profile,
            critical: { ...profile.critical, send: tiny, receive: tiny },
            optional: { ...profile.optional, send: tiny }
        });
        const { harness } = fixture;
        const sender = fixture.control(harness.getPeer(0)).pingService;
        const before = await sender.getRateCounters().request();
        sender.recordPing("optional").broadcast();
        await harness.transition.advanceState({
            txFn: (contract) => contract.add(1),
            waitForFinalization: true
        });
        const after = await sender.getRateCounters().request();
        expect(
            after.optional.send.dropped - before.optional.send.dropped
        ).to.equal(2);
        expect(after.critical.send.tooLarge).to.be.greaterThan(
            before.critical.send.tooLarge
        );
        expect(after.critical.receive.tooLarge).to.be.greaterThan(
            before.critical.receive.tooLarge
        );
        for (const peer of harness.peers) {
            const query = fixture.control(peer).query;
            const fork = await query.getForkId().request();
            const height = await query.getLatestBlockHeight(fork).request();
            const block = await query.getBlockByHeight(fork, height!).request();
            if (!block) throw new Error("Finalized block missing");
            const signers = new Set([
                block.author,
                ...block.confirmationSignerAddresses
            ]);
            expect([...signers]).to.have.members(
                harness.peers.map((p) => p.address)
            );
        }
    });

    it("releases execution occupancy after a rejected peer request", async function () {
        await fixture.setup(2, { ...profile, maxConcurrent: 1 });
        const sender = fixture.control(fixture.harness.getPeer(0)).pingService;
        const to = fixture.harness.getPeer(1);
        const receiver = fixture.control(to).pingService;
        const result = await sender
            .fail("declined")
            .request(to.address)
            .catch((error: Error) => error.message);
        expect(result).to.equal("declined");
        expect(
            (await receiver.getRateCounters().request()).running.optional
        ).to.equal(0);
        expect(
            (await sender.sum(1, 1, "recovered").request(to.address)).sum
        ).to.equal(2);
    });
});
