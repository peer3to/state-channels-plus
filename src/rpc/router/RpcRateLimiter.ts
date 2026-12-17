import type { ChecksumAddress } from "@/types/types";

export type BlockWorkKind = "queued" | "stored";
type Stage = "send" | "receive" | "execute";
export type Priority = "critical" | "optional";
type Rate = { burst: number; refill: number };
type CapacitySample = {
    cpu: number;
    memory: number;
    send: number;
    receive: number;
};
type Rates = Record<Stage, Rate>;
type Bucket = { available: number; updated: number; depletedAtPause?: boolean };
type Account = Record<Priority, Partial<Record<Stage, Bucket>>>;
export type Source = {
    connection: object;
    address?: ChecksumAddress;
    participant: boolean;
};

export type RpcRateProfile = {
    participants: number;
    maxIdentities: number;
    minimumFrameCharge: number;
    critical: Rates;
    /** Combined critical execution for guests, handshake and scheduled block work. */
    criticalExecutionOverhead?: Rate;
    optional: Rates;
    maxConcurrent: number;
    adaptive?: {
        intervalMs: number;
        maxSampleAgeMs: number;
        recoveryStep: number;
    };
    enforceBestEffort: boolean;
};

// Six peers, four blocks/s, 250 ms receive jitter and one handshake.
// Per block: six 9,280-byte copies from one sender, up to 26 across five.
// Execution measures calls and scheduled attempts, not CPU time.
export const observationProfile: RpcRateProfile = {
    participants: 5,
    maxIdentities: 256,
    minimumFrameCharge: 1,
    critical: {
        send: { burst: 55680 + 572, refill: 4 * 55680 },
        receive: { burst: 2 * 55680 + 572, refill: 4 * 55680 },
        execute: { burst: 2 * 6 + 2, refill: 4 * 6 }
    },
    criticalExecutionOverhead: { burst: 2 * 26 + 5 * 2, refill: 4 * 26 },
    optional: {
        send: { burst: 55680, refill: 111360 },
        receive: { burst: 83520, refill: 111360 },
        execute: { burst: 6, refill: 12 }
    },
    maxConcurrent: 6,
    enforceBestEffort: false
};

const stages: Stage[] = ["send", "receive", "execute"];
const priorities: Priority[] = ["critical", "optional"];

function account(): Account {
    return { critical: {}, optional: {} };
}

function counters() {
    return { demand: 0, admitted: 0, exhausted: 0, tooLarge: 0, dropped: 0 };
}

function taskTimings() {
    return {
        started: 0,
        maxStartDelayMs: 0,
        totalElapsedMs: 0,
        maxElapsedMs: 0
    };
}

function stageCounters() {
    return { send: counters(), receive: counters(), execute: counters() };
}

function refill(bucket: Bucket, rate: Rate, now: number) {
    const elapsed = Math.max(0, now - bucket.updated);
    bucket.available = Math.min(
        rate.burst,
        bucket.available + (elapsed * rate.refill) / 1000
    );
    bucket.updated += elapsed;
}

function runtimeRate(rate: Rate, participants: number, overhead: Rate) {
    return {
        burst: rate.burst * participants + overhead.burst,
        refill: rate.refill * participants + overhead.refill
    };
}

function scaled(rate: Rate, factor: number) {
    return {
        burst: Math.floor(rate.burst * factor),
        refill: Math.floor(rate.refill * factor)
    };
}

export class RpcRateLimiter {
    private readonly runtime = account();
    private readonly overhead = account();
    private readonly anonymous = new WeakMap<object, Account>();
    private readonly peers = new Map<ChecksumAddress, Account>();
    private readonly totals = {
        critical: stageCounters(),
        optional: stageCounters()
    };
    private readonly blockWork = {
        ...counters(),
        active: 0,
        peak: 0,
        queued: taskTimings(),
        stored: taskTimings()
    };
    private readonly criticalConcurrency = { peak: 0, exceeded: 0 };
    private readonly running = { critical: 0, optional: 0 };
    private readonly profile: RpcRateProfile;
    private readonly rates: Record<Priority, Rates>;
    private readonly fractions = { send: 1, receive: 1, execute: 1 };
    private lastSample?: number;
    private lastGrowth = -Infinity;

    constructor(profile: RpcRateProfile = observationProfile) {
        const {
            participants,
            maxIdentities,
            maxConcurrent,
            minimumFrameCharge
        } = profile;
        const values = [
            participants,
            maxIdentities,
            maxConcurrent,
            minimumFrameCharge
        ];
        this.profile = structuredClone(profile);
        for (const priority of priorities) {
            for (const stage of stages) {
                const rate = profile[priority][stage];
                const overhead = this.overheadRate(priority, stage, rate);
                const aggregate = runtimeRate(rate, participants, overhead);
                const { burst, refill } = rate;
                values.push(
                    burst,
                    refill,
                    overhead.burst,
                    overhead.refill,
                    aggregate.burst,
                    aggregate.refill
                );
                if (stage !== "execute" && burst < minimumFrameCharge)
                    throw new RangeError(
                        "Minimum RPC charge exceeds frame budget"
                    );
            }
        }
        if (
            maxIdentities < participants ||
            values.some((value) => !Number.isSafeInteger(value) || value <= 0)
        )
            throw new RangeError("Invalid RPC rate profile");
        const adaptive = profile.adaptive;
        if (
            adaptive &&
            (!Number.isSafeInteger(adaptive.intervalMs) ||
                adaptive.intervalMs <= 0 ||
                !Number.isSafeInteger(adaptive.maxSampleAgeMs) ||
                adaptive.maxSampleAgeMs <= adaptive.intervalMs ||
                !(adaptive.recoveryStep > 0 && adaptive.recoveryStep <= 1))
        )
            throw new RangeError(
                "Invalid RPC sampling interval or recovery step"
            );
        this.rates = {
            critical: this.profile.critical,
            optional: structuredClone(this.profile.optional)
        };
        if (adaptive) this.resize(0);
    }

    /** Spare fractions after critical reservations, supplied by the runtime host. */
    public updateCapacity(now: number, sample?: CapacitySample) {
        if (
            !this.profile.adaptive ||
            (this.lastSample !== undefined && now < this.lastSample)
        )
            return;
        this.expire(now);
        this.resize(now, sample);
        this.lastSample = sample ? now : undefined;
    }

    public snapshot() {
        return {
            ...structuredClone(this.totals),
            running: { ...this.running },
            criticalConcurrency: { ...this.criticalConcurrency },
            blockWork: structuredClone(this.blockWork),
            identities: this.peers.size
        };
    }

    public authenticate(
        connection: object,
        address: ChecksumAddress,
        now: number
    ) {
        this.expire(now);
        const previous = this.anonymous.get(connection);
        if (!previous) return;
        const peer = this.identity(address, now);
        if (!peer) return;
        for (const priority of priorities) {
            for (const stage of stages) {
                const spent = previous[priority][stage];
                if (!spent) continue;
                const rate = this.rates[priority][stage];
                const provisional = this.profile[priority][stage];
                refill(spent, provisional, now);
                const destination = this.balance(
                    peer,
                    priority,
                    stage,
                    rate,
                    now
                );
                // Overlapping connections may together owe more than the remaining credit.
                destination.available -= provisional.burst - spent.available;
            }
        }
        this.anonymous.delete(connection);
    }

    public frame(
        source: Source,
        priority: Priority,
        stage: "receive" | "send",
        bytes: number,
        now: number
    ) {
        return this.charge(source, priority, stage, bytes, now);
    }

    public shouldDrop(
        stage: Stage,
        decision: ReturnType<RpcRateLimiter["frame"]>
    ) {
        if (!this.profile.enforceBestEffort || decision === "admitted")
            return false;
        this.totals.optional[stage].dropped++;
        return true;
    }

    public beginExecution(
        source: Source,
        priority: Priority,
        cost: number,
        bestEffort: boolean,
        now: number
    ) {
        const result = this.charge(source, priority, "execute", cost, now);
        if (
            priority === "optional" &&
            bestEffort &&
            this.shouldDrop("execute", result)
        )
            return undefined;
        this.running[priority]++;
        if (priority === "critical") this.recordCriticalStart();
        return () => {
            this.running[priority]--;
        };
    }

    /** Charge a shared attempt at scheduling. A cancelled timer never occupies a slot. */
    public observeBlockWork(
        kind: BlockWorkKind,
        task: () => Promise<void>,
        scheduledAt = performance.now()
    ) {
        this.charge(undefined, "critical", "execute", 1, scheduledAt);
        const work = this.blockWork[kind];
        return async () => {
            const start = performance.now();
            work.maxStartDelayMs = Math.max(
                work.maxStartDelayMs,
                start - scheduledAt
            );
            work.started++;
            this.blockWork.active++;
            this.recordCriticalStart();
            this.blockWork.peak = Math.max(
                this.blockWork.peak,
                this.blockWork.active
            );
            try {
                await task();
            } finally {
                this.blockWork.active--;
                const elapsed = performance.now() - start;
                work.totalElapsedMs += elapsed;
                work.maxElapsedMs = Math.max(work.maxElapsedMs, elapsed);
            }
        };
    }

    private recordCriticalStart() {
        const active = this.running.critical + this.blockWork.active;
        this.criticalConcurrency.peak = Math.max(
            this.criticalConcurrency.peak,
            active
        );
        if (active > this.profile.maxConcurrent)
            this.criticalConcurrency.exceeded++;
    }

    private expire(now: number) {
        const adaptive = this.profile.adaptive;
        if (
            adaptive &&
            this.lastSample !== undefined &&
            now - this.lastSample > adaptive.maxSampleAgeMs
        ) {
            this.resize(this.lastSample + adaptive.maxSampleAgeMs);
            this.lastSample = undefined;
        }
    }

    private resize(now: number, sample?: CapacitySample) {
        const adaptive = this.profile.adaptive;
        if (!adaptive) return;
        const canGrow = now - this.lastGrowth >= adaptive.intervalMs;
        for (const stage of stages) {
            const spare = sample
                ? Math.min(
                      sample.cpu,
                      sample.memory,
                      stage === "execute" ? 1 : sample[stage]
                  )
                : 0;
            const ceiling = Number.isFinite(spare)
                ? Math.max(0, Math.min(1, spare))
                : 0;
            const previous = this.fractions[stage];
            const fraction = Math.min(
                ceiling,
                previous + (canGrow ? adaptive.recoveryStep : 0)
            );
            if (fraction === previous) continue;
            const old = this.rates.optional[stage];
            const next = scaled(this.profile.optional[stage], fraction);
            // Settle elapsed time at the old rate. Increasing a ceiling never mints credit.
            const clamp = (owner: Account, multiple: number) => {
                const bucket = this.balance(
                    owner,
                    "optional",
                    stage,
                    scaled(old, multiple),
                    now
                );
                // At a zero ceiling, the balance alone cannot distinguish idle peers from spent ones.
                if (old.burst && !next.burst)
                    bucket.depletedAtPause =
                        bucket.available < old.burst * multiple;
                bucket.available = Math.min(
                    bucket.available,
                    next.burst * multiple
                );
            };
            clamp(this.runtime, this.profile.participants + 1);
            clamp(this.overhead, 1);
            for (const peer of this.peers.values()) clamp(peer, 1);
            this.rates.optional[stage] = next;
            this.fractions[stage] = fraction;
        }
        if (canGrow && sample) this.lastGrowth = now;
    }

    private overheadRate(priority: Priority, stage: Stage, rate: Rate) {
        return priority === "critical" && stage === "execute"
            ? (this.profile.criticalExecutionOverhead ?? rate)
            : rate;
    }

    private charge(
        source: Source | undefined,
        priority: Priority,
        stage: Stage,
        amount: number,
        now: number
    ) {
        this.expire(now);
        // Shared block work has no individual sender. It spends only overhead and runtime credit.
        const stats = source ? this.totals[priority][stage] : this.blockWork;
        const cost =
            stage === "execute"
                ? amount
                : Math.max(amount, this.profile.minimumFrameCharge);
        stats.demand += amount;
        const peer = source && this.lookup(source, now);
        const rate = this.rates[priority][stage];
        const overhead = this.overheadRate(priority, stage, rate);
        const aggregate = runtimeRate(
            rate,
            this.profile.participants,
            overhead
        );
        const balances = [
            this.balance(this.runtime, priority, stage, aggregate, now)
        ];
        const shared = !source?.participant || !source.address;
        if (shared)
            balances.push(
                this.balance(this.overhead, priority, stage, overhead, now)
            );
        // Provisional accounts track actual spending against a fixed rate. The
        // shared guest bucket enforces the tighter adaptive cap before proof.
        const peerRate = source?.address ? rate : this.profile[priority][stage];
        if (peer)
            balances.push(this.balance(peer, priority, stage, peerRate, now));
        // A queued task spends rate credit now but occupies a slot only when its timer fires.
        const occupied =
            source !== undefined &&
            stage === "execute" &&
            this.running[priority] +
                (priority === "critical" ? this.blockWork.active : 0) >=
                this.profile.maxConcurrent;
        if (
            cost > this.profile[priority][stage].burst ||
            (shared && priority === "critical" && cost > overhead.burst)
        ) {
            stats.tooLarge++;
            return "tooLarge" as const;
        }
        if (
            (source && !peer) ||
            occupied ||
            balances.some((bucket) => bucket.available < cost)
        ) {
            stats.exhausted++;
            return "exhausted" as const;
        }
        for (const bucket of balances) bucket.available -= cost;
        stats.admitted++;
        return "admitted" as const;
    }

    private lookup(source: Source, now: number) {
        if (source.address) {
            if (this.anonymous.has(source.connection))
                this.authenticate(source.connection, source.address, now);
            return this.identity(source.address, now);
        }
        let peer = this.anonymous.get(source.connection);
        if (!peer) {
            peer = account();
            this.anonymous.set(source.connection, peer);
        }
        return peer;
    }

    private identity(address: ChecksumAddress, now: number) {
        const existing = this.peers.get(address);
        if (existing) return existing;
        if (this.peers.size >= this.profile.maxIdentities) {
            for (const [key, peer] of this.peers) {
                if (this.recovered(peer, now)) {
                    this.peers.delete(key);
                    break;
                }
            }
            if (this.peers.size >= this.profile.maxIdentities) return undefined;
        }
        const peer = account();
        this.peers.set(address, peer);
        return peer;
    }

    private recovered(peer: Account, now: number) {
        for (const priority of priorities) {
            for (const stage of stages) {
                const bucket = peer[priority][stage];
                if (!bucket) continue;
                const rate = this.rates[priority][stage];
                refill(bucket, rate, now);
                if (
                    bucket.available < rate.burst ||
                    (!rate.burst && bucket.depletedAtPause)
                )
                    return false;
            }
        }
        return true;
    }

    private balance(
        owner: Account,
        priority: Priority,
        stage: Stage,
        rate: Rate,
        now: number
    ) {
        const bucket = (owner[priority][stage] ??= {
            available: rate.burst,
            updated: now
        });
        refill(bucket, rate, now);
        return bucket;
    }
}
