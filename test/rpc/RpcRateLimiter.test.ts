import {
    observationProfile,
    RpcRateLimiter
} from "@/rpc/router/RpcRateLimiter";
import { expect } from "chai";
import { Wallet } from "ethers";

describe("RpcRateLimiter", () => {
    const peer = {
        connection: {},
        address: Wallet.createRandom().address,
        participant: true
    };
    const other = {
        connection: {},
        address: Wallet.createRandom().address,
        participant: true
    };
    const guest = { connection: {}, participant: false };
    const profile = {
        ...observationProfile,
        participants: 2,
        enforceBestEffort: true
    };
    const burst = profile.optional.send.burst;

    it("admits an exact burst and recovers only after sufficient elapsed time", () => {
        const limiter = new RpcRateLimiter(profile);
        expect(limiter.frame(peer, "optional", "send", burst, 10)).to.equal(
            "admitted"
        );
        expect(limiter.frame(peer, "optional", "send", burst, 509)).to.equal(
            "exhausted"
        );
        expect(limiter.frame(peer, "optional", "send", burst, 510)).to.equal(
            "admitted"
        );
    });

    it("reports indivisible oversize demand without spending either balance", () => {
        const limiter = new RpcRateLimiter(profile);
        expect(limiter.frame(peer, "optional", "send", burst + 1, 0)).to.equal(
            "tooLarge"
        );
        expect(limiter.frame(peer, "optional", "send", burst, 0)).to.equal(
            "admitted"
        );
        expect(limiter.snapshot().optional.send.demand).to.equal(2 * burst + 1);
    });

    it("preserves the final participant share after other peers and handshake traffic spend theirs", () => {
        const limiter = new RpcRateLimiter(profile);
        const burst = profile.critical.send.burst;
        expect(limiter.frame(peer, "critical", "send", burst, 0)).to.equal(
            "admitted"
        );
        expect(limiter.frame(peer, "critical", "send", 1, 0)).to.equal(
            "exhausted"
        );
        expect(limiter.frame(guest, "critical", "send", burst, 0)).to.equal(
            "admitted"
        );
        expect(limiter.frame(other, "critical", "send", burst, 0)).to.equal(
            "admitted"
        );
    });

    it("shares an address balance across overlapping transports and role changes", () => {
        const limiter = new RpcRateLimiter(profile);
        limiter.frame(
            { ...peer, participant: false },
            "optional",
            "send",
            burst,
            0
        );
        expect(
            limiter.frame({ ...peer, connection: {} }, "optional", "send", 1, 0)
        ).to.equal("exhausted");
    });

    it("carries spending before proof into the verified account exactly once", () => {
        const limiter = new RpcRateLimiter(profile);
        limiter.frame(guest, "optional", "send", burst - 2, 0);
        limiter.authenticate(guest.connection, peer.address, 0);
        limiter.authenticate(guest.connection, peer.address, 0);
        expect(limiter.frame(peer, "optional", "send", 2, 0)).to.equal(
            "admitted"
        );
        expect(limiter.frame(peer, "optional", "send", 1, 0)).to.equal(
            "exhausted"
        );
    });

    it("combines guest demand without consuming participant credit", () => {
        const limiter = new RpcRateLimiter(profile);
        limiter.frame(guest, "optional", "send", burst, 0);
        expect(
            limiter.frame(
                { ...peer, participant: false },
                "optional",
                "send",
                1,
                0
            )
        ).to.equal("exhausted");
        expect(limiter.frame(peer, "optional", "send", burst, 0)).to.equal(
            "admitted"
        );
    });

    it("refuses new identities until a depleted record has recovered", () => {
        const limiter = new RpcRateLimiter({
            ...profile,
            participants: 1,
            maxIdentities: 1
        });
        limiter.frame(peer, "optional", "send", burst, 0);
        expect(limiter.frame(other, "optional", "send", 1, 0)).to.equal(
            "exhausted"
        );
        expect(limiter.frame(peer, "optional", "send", 1, 0)).to.equal(
            "exhausted"
        );
        expect(limiter.frame(other, "optional", "send", burst, 500)).to.equal(
            "admitted"
        );
        expect(limiter.snapshot().identities).to.equal(1);
    });

    it("keeps optional execution occupied across refill until its handler settles", () => {
        const limiter = new RpcRateLimiter({ ...profile, maxConcurrent: 1 });
        const release = limiter.beginExecution(peer, "optional", 6, true, 0);
        expect(limiter.beginExecution(other, "optional", 6, true, 1000)).to.be
            .undefined;
        release!();
        expect(
            limiter.beginExecution(other, "optional", 6, true, 1000)
        ).to.be.a("function");
    });

    it("retains mandatory execution after exhausting its observation allowance", () => {
        const limiter = new RpcRateLimiter(profile);
        const release = limiter.beginExecution(
            peer,
            "critical",
            profile.critical.execute.burst + 1,
            false,
            0
        );
        expect(limiter.snapshot().critical.execute.tooLarge).to.equal(1);
        release!();
        expect(limiter.snapshot().running.critical).to.equal(0);
    });

    it("keeps receive bytes spent when optional execution is refused", () => {
        const limiter = new RpcRateLimiter(profile);
        limiter.frame(
            peer,
            "optional",
            "receive",
            profile.optional.receive.burst,
            0
        );
        expect(limiter.beginExecution(peer, "optional", 7, true, 0)).to.be
            .undefined;
        expect(limiter.frame(peer, "optional", "receive", 1, 0)).to.equal(
            "exhausted"
        );
        expect(limiter.frame(peer, "optional", "send", burst, 0)).to.equal(
            "admitted"
        );
        expect(limiter.frame(peer, "critical", "receive", 1, 0)).to.equal(
            "admitted"
        );
    });

    it("records excess in observation mode without suppressing the invocation", () => {
        const limiter = new RpcRateLimiter();
        const release = limiter.beginExecution(peer, "optional", 7, true, 0);
        release!();
        expect(limiter.snapshot().optional.execute).to.include({
            tooLarge: 1,
            dropped: 0
        });
    });

    it("rejects a profile that cannot track its supported participants", () => {
        expect(
            () => new RpcRateLimiter({ ...profile, maxIdentities: 1 })
        ).to.throw(RangeError);
    });

    it("scales optional bandwidth to the tightest resource without reducing critical capacity", () => {
        const limiter = new RpcRateLimiter({
            ...profile,
            adaptive: {
                intervalMs: 1000,
                maxSampleAgeMs: 1500,
                recoveryStep: 1
            }
        });
        limiter.updateCapacity(0, {
            cpu: 0.8,
            memory: 0.5,
            send: 0.75,
            receive: 1
        });
        expect(
            limiter.frame(peer, "optional", "send", burst / 2, 500)
        ).to.equal("admitted");
        expect(limiter.frame(peer, "optional", "send", 1, 500)).to.equal(
            "exhausted"
        );
        expect(limiter.frame(peer, "critical", "send", burst, 500)).to.equal(
            "admitted"
        );
    });

    it("clamps reduced balances and grows one step per interval without refunding spend", () => {
        const limiter = new RpcRateLimiter({
            ...profile,
            adaptive: {
                intervalMs: 1000,
                maxSampleAgeMs: 1500,
                recoveryStep: 0.5
            }
        });
        const full = { cpu: 1, memory: 1, send: 1, receive: 1 };
        limiter.updateCapacity(0, full);
        limiter.updateCapacity(500, full);
        expect(limiter.frame(peer, "optional", "send", burst, 500)).to.equal(
            "exhausted"
        );
        limiter.updateCapacity(800, { ...full, cpu: 0.25 });
        limiter.updateCapacity(1000, full);
        expect(
            limiter.frame(peer, "optional", "send", burst / 4 + 1, 1000)
        ).to.equal("exhausted");
        expect(
            limiter.frame(peer, "optional", "send", burst / 4, 1000)
        ).to.equal("admitted");
    });

    it("pauses optional work when an adaptive sample expires", () => {
        const limiter = new RpcRateLimiter({
            ...profile,
            adaptive: {
                intervalMs: 1000,
                maxSampleAgeMs: 1500,
                recoveryStep: 1
            }
        });
        limiter.updateCapacity(0, { cpu: 1, memory: 1, send: 1, receive: 1 });
        expect(limiter.frame(peer, "optional", "send", 1, 1501)).to.equal(
            "exhausted"
        );
        expect(limiter.beginExecution(peer, "optional", 1, true, 1501)).to.be
            .undefined;
        expect(limiter.frame(peer, "critical", "send", 1, 1501)).to.equal(
            "admitted"
        );
    });

    it("allows recovery when successive samples arrive just after the growth interval", () => {
        const limiter = new RpcRateLimiter({
            ...profile,
            adaptive: {
                intervalMs: 1000,
                maxSampleAgeMs: 1500,
                recoveryStep: 0.5
            }
        });
        const full = { cpu: 1, memory: 1, send: 1, receive: 1 };
        limiter.updateCapacity(0, full);
        limiter.updateCapacity(1001, full);
        expect(limiter.frame(peer, "optional", "send", burst, 1501)).to.equal(
            "admitted"
        );
    });

    it("carries the full reconnect debit onto an already depleted address", () => {
        const limiter = new RpcRateLimiter(profile);
        limiter.frame(peer, "optional", "send", burst, 0);
        limiter.frame(guest, "optional", "send", burst, 0);
        limiter.authenticate(guest.connection, peer.address, 0);
        expect(limiter.frame(peer, "optional", "send", 1, 500)).to.equal(
            "exhausted"
        );
        expect(limiter.frame(peer, "optional", "send", burst, 1000)).to.equal(
            "admitted"
        );
    });

    it("allows a new participant during a pause when the previous identity has fully recovered", () => {
        const limiter = new RpcRateLimiter({
            ...profile,
            participants: 1,
            maxIdentities: 1,
            adaptive: {
                intervalMs: 1000,
                maxSampleAgeMs: 1500,
                recoveryStep: 1
            }
        });
        limiter.updateCapacity(0, { cpu: 1, memory: 1, send: 1, receive: 1 });
        expect(limiter.frame(peer, "optional", "send", burst, 500)).to.equal(
            "admitted"
        );
        limiter.updateCapacity(1000);
        expect(limiter.frame(other, "critical", "send", 1, 1000)).to.equal(
            "admitted"
        );
        expect(limiter.snapshot().identities).to.equal(1);
    });

    it("keeps depleted identities through a paused sampling window", () => {
        const limiter = new RpcRateLimiter({
            ...profile,
            participants: 1,
            maxIdentities: 1,
            adaptive: {
                intervalMs: 1000,
                maxSampleAgeMs: 1500,
                recoveryStep: 1
            }
        });
        limiter.updateCapacity(0, { cpu: 1, memory: 1, send: 1, receive: 1 });
        limiter.frame(peer, "optional", "send", burst, 500);
        limiter.updateCapacity(500);
        expect(limiter.frame(other, "critical", "send", 1, 500)).to.equal(
            "exhausted"
        );
        expect(limiter.frame(peer, "critical", "send", 1, 500)).to.equal(
            "admitted"
        );
    });

    it("transfers only actual provisional spend when the guest ceiling changes", () => {
        const limiter = new RpcRateLimiter({
            ...profile,
            adaptive: {
                intervalMs: 1000,
                maxSampleAgeMs: 1500,
                recoveryStep: 0.5
            }
        });
        const full = { cpu: 1, memory: 1, send: 1, receive: 1 };
        limiter.updateCapacity(0, full);
        limiter.frame(guest, "optional", "send", 10, 1000);
        limiter.updateCapacity(1000, full);
        limiter.authenticate(guest.connection, peer.address, 1000);
        expect(
            limiter.frame(peer, "optional", "send", burst - 10, 1000)
        ).to.equal("admitted");
        expect(limiter.frame(peer, "optional", "send", 1, 1000)).to.equal(
            "exhausted"
        );
    });

    it("rejects a sampling deadline that cannot accommodate the growth interval", () => {
        expect(
            () =>
                new RpcRateLimiter({
                    ...profile,
                    adaptive: {
                        intervalMs: 1000,
                        maxSampleAgeMs: 1000,
                        recoveryStep: 0.5
                    }
                })
        ).to.throw(RangeError);
    });

    it("recovers a disposable handler after a temporary execution deficit", () => {
        const limiter = new RpcRateLimiter(profile);
        limiter.beginExecution(peer, "optional", 6, true, 0)!();
        expect(limiter.beginExecution(peer, "optional", 2, true, 0)).to.be
            .undefined;
        expect(limiter.beginExecution(peer, "optional", 2, true, 200)).to.be.a(
            "function"
        );
        expect(limiter.snapshot().optional.execute).to.include({
            exhausted: 1,
            dropped: 1
        });
    });

    it("charges scheduled block work to overhead while preserving each participant allowance", async () => {
        const limiter = new RpcRateLimiter({
            ...profile,
            criticalExecutionOverhead: undefined
        });
        const cost = profile.critical.execute.burst;
        const first = limiter.beginExecution(
            guest,
            "critical",
            cost - 1,
            false,
            0
        );
        first!();
        const scheduled = limiter.observeBlockWork("queued", async () => {}, 0);
        expect(limiter.snapshot().blockWork).to.include({
            admitted: 1,
            active: 0
        });
        limiter.beginExecution(guest, "critical", 1, false, 0)!();
        limiter.beginExecution(peer, "critical", cost, false, 0)!();
        limiter.beginExecution(other, "critical", cost, false, 0)!();
        expect(limiter.snapshot().critical.execute).to.include({
            admitted: 3,
            exhausted: 1
        });
        const pending = limiter.snapshot().blockWork;
        await scheduled();
        expect(pending.queued.started).to.equal(0);
        expect(limiter.snapshot().blockWork.queued.started).to.equal(1);
        expect(limiter.snapshot().blockWork.active).to.equal(0);
    });

    it("observes overlapping required block work through rejection and releases both slots", async () => {
        const limiter = new RpcRateLimiter({ ...profile, maxConcurrent: 1 });
        const outer = limiter.observeBlockWork("queued", async () => {
            const inner = limiter.observeBlockWork("stored", async () => {
                expect(limiter.snapshot().blockWork.active).to.equal(2);
                throw new Error("interrupted");
            });
            await inner();
        });
        const result = await outer().catch((error: Error) => error.message);
        expect(result).to.equal("interrupted");
        expect(limiter.snapshot().blockWork).to.include({
            admitted: 2,
            exhausted: 0,
            active: 0,
            peak: 2,
            dropped: 0
        });
        const { blockWork, identities, criticalConcurrency } =
            limiter.snapshot();
        expect(criticalConcurrency).to.deep.equal({ peak: 2, exceeded: 1 });
        expect(blockWork.queued.started).to.equal(1);
        expect(blockWork.stored.started).to.equal(1);
        expect(identities).to.equal(0);
    });

    it("shares critical occupancy with handlers and leaves disposable execution independent", async () => {
        const limiter = new RpcRateLimiter({ ...profile, maxConcurrent: 1 });
        await limiter.observeBlockWork(
            "queued",
            async () => {
                limiter.beginExecution(peer, "critical", 1, false, 0)!();
                limiter.beginExecution(peer, "optional", 1, true, 0)!();
            },
            0
        )();
        limiter.beginExecution(peer, "critical", 1, false, 0)!();
        expect(limiter.snapshot().critical.execute).to.include({
            exhausted: 1,
            admitted: 1
        });
        expect(limiter.snapshot().optional.execute.admitted).to.equal(1);
    });

    it("fits a handshake and two coincident confirmation bursts before sustaining four blocks per second", () => {
        const limiter = new RpcRateLimiter();
        const sources = Array.from({ length: 5 }, () => ({
            connection: {},
            address: Wallet.createRandom().address,
            participant: true
        }));
        for (const source of sources) {
            const pending = {
                connection: source.connection,
                participant: false
            };
            limiter.frame(pending, "critical", "send", 572, 0);
            limiter.frame(pending, "critical", "receive", 572, 0);
            limiter.beginExecution(pending, "critical", 2, false, 0)!();
            limiter.authenticate(source.connection, source.address, 0);
        }
        for (let block = 0; block < 242; block++) {
            const now = Math.max(0, block - 1) * 250;
            for (const source of sources) {
                if (block !== 0)
                    limiter.frame(source, "critical", "send", 55680, now);
                limiter.frame(source, "critical", "receive", 55680, now);
                limiter.beginExecution(source, "critical", 6, false, now)!();
            }
            for (let attempt = 0; attempt < 26; attempt++)
                limiter.observeBlockWork("stored", async () => {}, now);
        }
        const { critical, blockWork } = limiter.snapshot();
        expect(critical.send.admitted).to.equal(5 * 242);
        expect(critical.receive.admitted).to.equal(5 * 243);
        expect(critical.execute.admitted).to.equal(5 * 243);
        expect(blockWork.admitted).to.equal(242 * 26);
    });

    it("refills shared execution independently while protecting the last participant credit", () => {
        const limiter = new RpcRateLimiter({
            ...profile,
            criticalExecutionOverhead: { burst: 2, refill: 2 }
        });
        const cost = profile.critical.execute.burst;
        limiter.beginExecution(peer, "critical", cost, false, 0)!();
        limiter.beginExecution(guest, "critical", 1, false, 0)!();
        limiter.observeBlockWork("queued", async () => {}, 0);
        limiter.observeBlockWork("queued", async () => {}, 499);
        limiter.observeBlockWork("queued", async () => {}, 500);
        limiter.beginExecution(other, "critical", cost, false, 500)!();
        const { critical, blockWork } = limiter.snapshot();
        expect(blockWork).to.include({ admitted: 2, exhausted: 1 });
        expect(critical.execute).to.include({ admitted: 3, exhausted: 0 });
    });

    it("rejects a shared execution rate with no refill", () => {
        expect(
            () =>
                new RpcRateLimiter({
                    ...profile,
                    criticalExecutionOverhead: { burst: 1, refill: 0 }
                })
        ).to.throw(RangeError);
    });

    it("rejects an unsafe aggregate even when each execution budget is a safe integer", () => {
        expect(
            () =>
                new RpcRateLimiter({
                    ...profile,
                    criticalExecutionOverhead: {
                        burst: Number.MAX_SAFE_INTEGER,
                        refill: 1
                    }
                })
        ).to.throw(RangeError);
    });

    it("counts overlap only at start when a scheduled merge outlives the receiving handler", async () => {
        const limiter = new RpcRateLimiter({ ...profile, maxConcurrent: 1 });
        const release = limiter.beginExecution(peer, "critical", 1, false, 0);
        const scheduled = limiter.observeBlockWork("stored", async () => {}, 0);
        release!();
        await scheduled();
        const { blockWork, criticalConcurrency } = limiter.snapshot();
        expect(blockWork).to.include({ admitted: 1, exhausted: 0, active: 0 });
        expect(criticalConcurrency).to.deep.equal({ peak: 1, exceeded: 0 });
    });

    it("reports a guest call larger than the shared burst without spending participant credit", () => {
        const limiter = new RpcRateLimiter({
            ...profile,
            criticalExecutionOverhead: { burst: 1, refill: 1 }
        });
        limiter.beginExecution(guest, "critical", 2, false, 0)!();
        limiter.beginExecution(
            peer,
            "critical",
            profile.critical.execute.burst,
            false,
            0
        )!();
        limiter.observeBlockWork("queued", async () => {}, 0);
        const { critical, blockWork } = limiter.snapshot();
        expect(critical.execute).to.include({
            admitted: 1,
            tooLarge: 1,
            exhausted: 0
        });
        expect(blockWork.admitted).to.equal(1);
    });
});
