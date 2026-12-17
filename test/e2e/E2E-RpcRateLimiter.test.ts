import { observationProfile } from "@/rpc/router/RpcRateLimiter";
import { serializeRpc } from "@/rpc/Rpc";
import { sleep } from "@/utils";
import { recordRpcRound, rpcRoundSettings } from "@test/fixtures/node/RpcRound";
import { PingPongE2EFixture } from "@test/fixtures/PingPongE2EFixture";
import { waitFor } from "@test/utils/waitFor";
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

    it("admits each sender at its execution bound and drops the next affordable notification", async function () {
        await fixture.setup(3, {
            ...profile,
            optional: { ...profile.optional, execute: { burst: 2, refill: 1 } }
        });
        const { harness } = fixture;
        const target = harness.getPeer(2);
        const receiver = fixture.control(target).pingService;
        const before = (await receiver.getRateCounters().request()).optional
            .execute;
        for (const peer of [harness.getPeer(0), harness.getPeer(1)]) {
            const sender = fixture.control(peer).pingService;
            sender.recordPing(peer.address).sendOne(target.address);
            sender.recordPing("excess").sendOne(target.address);
        }
        await waitFor(
            async () =>
                (await receiver.getRateCounters().request()).optional.execute
                    .demand >=
                before.demand + 8
        );
        const after = (await receiver.getRateCounters().request()).optional
            .execute;
        expect(after.admitted - before.admitted).to.equal(2);
        expect(after.exhausted - before.exhausted).to.equal(2);
        expect(after.tooLarge).to.equal(before.tooLarge);
        expect(after.dropped - before.dropped).to.equal(2);
        expect(
            await receiver.getReceivedPingNonces().request()
        ).to.have.members([
            harness.getPeer(0).address,
            harness.getPeer(1).address
        ]);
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

    it("finalizes a six-peer rotation while every participant exceeds optional execution credit", async function () {
        await fixture.setup(6, {
            ...profile,
            optional: { ...profile.optional, execute: { burst: 1, refill: 1 } }
        });
        const { harness } = fixture;
        const controls = harness.peers.map((peer) => fixture.control(peer));
        const snapshots = () =>
            Promise.all(
                controls.map(({ pingService }) =>
                    pingService.getRateCounters().request()
                )
            );
        const before = await snapshots();
        const participants = harness.peers.map((peer) => peer.address);
        const durationsMs: number[] = [];
        const startsMs: number[] = [];
        const { intervalMs, rounds } = rpcRoundSettings();
        const blockCount = participants.length * rounds;
        const base = performance.now();
        for (let index = 0; index < blockCount; index++) {
            const remaining = intervalMs - (durationsMs.at(-1) ?? intervalMs);
            if (remaining > 0) await sleep(remaining);
            const start = performance.now();
            startsMs.push(start - base);
            for (const { pingService } of controls)
                pingService.recordPing(String(index)).broadcast();
            await harness.transition.advanceState({
                txFn: (contract) => contract.add(1),
                waitForFinalization: true
            });
            durationsMs.push(performance.now() - start);
        }
        const expectedDrops = blockCount * (participants.length - 1);
        await waitFor(async () =>
            (await snapshots()).every(
                (value, index) =>
                    value.optional.execute.dropped -
                        before[index].optional.execute.dropped >=
                        expectedDrops &&
                    value.blockWork.active === 0 &&
                    value.blockWork.queued.started +
                        value.blockWork.stored.started ===
                        value.blockWork.demand
            )
        );
        const after = await snapshots();
        const views = await Promise.all(
            controls.map(async ({ query }) => {
                const fork = await query.getForkId().request();
                const height = await query.getLatestBlockHeight(fork).request();
                if (height === null || height === undefined)
                    throw new Error("Missing tip");
                return Promise.all(
                    Array.from({ length: blockCount }, async (_, offset) => {
                        const block = await query
                            .getBlockByHeight(fork, height - offset)
                            .request();
                        if (!block)
                            throw new Error("Missing block in rotation");
                        return block;
                    })
                );
            })
        );
        recordRpcRound({
            before,
            after,
            intervalMs,
            startsMs,
            durationsMs,
            onChainViews: views.map(
                (blocks) =>
                    blocks.filter((block) => block.onChainTimestamp !== null)
                        .length
            )
        });
        for (const [index, blocks] of views.entries()) {
            expect(
                after[index].optional.execute.dropped -
                    before[index].optional.execute.dropped
            ).to.equal(expectedDrops);
            expect(after[index].blockWork.queued.started).to.be.greaterThan(
                before[index].blockWork.queued.started
            );
            expect(after[index].blockWork.stored.started).to.be.greaterThan(
                before[index].blockWork.stored.started
            );
            for (
                let offset = 0;
                offset < blockCount;
                offset += participants.length
            ) {
                const rotation = blocks.slice(
                    offset,
                    offset + participants.length
                );
                expect(rotation.map((block) => block.author)).to.have.members(
                    participants
                );
            }
            for (const [offset, block] of blocks.entries()) {
                expect(block.hash).to.equal(views[0][offset].hash);
                const signers = new Set([
                    block.author,
                    ...block.confirmationSignerAddresses
                ]);
                expect([...signers]).to.have.members(participants);
            }
        }
    });

    it("resumes disposable traffic on the same session after capacity returns without replaying a drop", async function () {
        await fixture.setup(2, {
            ...profile,
            adaptive: {
                intervalMs: 1000,
                maxSampleAgeMs: 10000,
                recoveryStep: 1
            }
        });
        const { harness } = fixture;
        const sender = fixture.control(harness.getPeer(0)).pingService;
        const destination = harness.getPeer(1).address;
        sender.recordPing("paused").sendOne(destination);
        expect(
            (await sender.getRateCounters().request()).optional.send.dropped
        ).to.equal(1);
        expect(
            (await sender.sum(1, 2, "required").request(destination)).sum
        ).to.equal(3);

        await Promise.all(
            harness.peers.map((peer) =>
                harness.execOnHost(peer, (sm) => {
                    sm.p2pManager.rpcRateLimiter.updateCapacity(
                        performance.now(),
                        { cpu: 1, memory: 1, send: 1, receive: 1 }
                    );
                })
            )
        );
        // A restored budget starts empty. Wait for the two-unit notification to refill.
        await sleep(Math.ceil(2000 / profile.optional.execute.refill));
        sender.recordPing("resumed").sendOne(destination);
        expect(
            await sender.getReceivedPingNonces().request(destination)
        ).to.deep.equal(["resumed"]);
    });
});
