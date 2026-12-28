// @spec-test-coverage-ignore: info-log probe of a peer component, a hold of the dispute resends, the resend delay of a submission the node refuses, and a kill resend in the kill period's last block
import type { ForkId } from "@/types/types";
import {
    drainNativeBalance,
    type DrainedBalance
} from "@test/fixtures/BotConnectionFixesStaging";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

type HarnessPeer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** The task label of the dispute manager's resend of a submission the node refused. */
export const DISPUTE_RESEND_TASK = "dispute resend";

/**
 * Holds the peer's dispute resends: each is recorded and runs only on
 * `runSuppressed`. `resends` counts those scheduled so far.
 */
export async function holdDisputeResends(
    h: MathPeerTestHarness,
    peer: HarnessPeer
) {
    const tasks = await h.rpcStub.recordScheduledTasks(peer.index, {
        suppressPrefix: DISPUTE_RESEND_TASK
    });
    return {
        resends: async () =>
            (await tasks.tasks()).filter(
                (task) => task.taskName === DISPUTE_RESEND_TASK
            ).length,
        runSuppressed: tasks.runSuppressed,
        restore: tasks.restore
    };
}

/**
 * Of a `stageHeldAudit` staging: with the auditor's balance drained, starts
 * the audit and waits until an evidence upload is refused at submission and
 * its resend waits; refunds, waits past the evidence period and runs the
 * resend. With `isForceJoinJoined`, a force-join dispute of the fork joins
 * the waiting resend first. Returns the audit and the auditor's
 * submissions before the resend.
 */
export async function resendEvidenceAfterPeriod(
    h: MathPeerTestHarness,
    staged: {
        auditor: HarnessPeer;
        auditorUploads: { submissions: () => Promise<unknown[]> };
        evidenceEnd: number;
        startAudit: () => Promise<void>;
    },
    { isForceJoinJoined = false } = {}
) {
    const { auditor, auditorUploads } = staged;
    const logs = await recordLogs(h, auditor, ["disputeManager"]);
    const tasks = await holdDisputeResends(h, auditor);
    let drained: DrainedBalance | undefined;
    try {
        drained = await drainNativeBalance(h, auditor);
        const audit = staged.startAudit();
        // a rejection before the test awaits it is no unhandled one
        audit.catch(() => undefined);
        await waitFor(
            async () =>
                (await logs.count(
                    "dispute: the node refused the transaction at submission"
                )) >= 1 && (await tasks.resends()) === 1,
            h.event.protocolEventTimeoutMs()
        );
        const sent = (await auditorUploads.submissions()).length;
        if (isForceJoinJoined)
            await h.execOnHost(auditor, (sm) => {
                // it ends with the resend it joins
                void sm.disputeManager
                    .dispute(sm.forkId, { isForceJoin: true })
                    .catch(() => undefined);
                return true;
            });
        await drained.refund();
        await h.event.waitUntilTimestamp(staged.evidenceEnd + 1);
        expect(await tasks.runSuppressed()).to.equal(1);
        return { audit, sent };
    } finally {
        await drained?.refund();
        await tasks.restore();
        await logs.restore();
    }
}

/** One entry of a component's logger: its message and metadata. */
export type RecordedLog = { message: string; meta: unknown[] };

/**
 * Record-only probe on the `level` entries (default `info`) of the logger of
 * the component `path` reaches from the peer's state manager (e.g.
 * `["reductionManager", "reductionExecutor"]`): every entry is still logged.
 * Returns the entries in order, the count of those with `message`, and the
 * restore.
 */
export async function recordLogs(
    h: MathPeerTestHarness,
    peer: HarnessPeer,
    path: string[],
    level: "info" | "warn" | "error" = "info"
): Promise<{
    entries: () => Promise<RecordedLog[]>;
    count: (message: string) => Promise<number>;
    restore: () => Promise<void>;
}> {
    await h.execOnHost(
        peer,
        (sm, args) => {
            const component = args.path.reduce<unknown>(
                (owner, key) => Reflect.get(owner as object, key),
                sm
            );
            const logger = Reflect.get(component as object, "logger") as Record<
                string,
                (message: string, ...meta: unknown[]) => void
            >;
            const log = logger[args.level].bind(logger);
            const entries: { message: string; meta: unknown[] }[] = [];
            Reflect.set(logger, `recorded-${args.level}-logs`, entries);
            logger[args.level] = (message: string, ...meta: unknown[]) => {
                // a plain copy the RPC response can carry: metadata can
                // hold bigints (a transaction's fields) and cycles
                const seen = new WeakSet<object>();
                const plain = JSON.stringify(meta, (_key, value: unknown) => {
                    if (typeof value === "bigint") return value.toString();
                    if (typeof value === "object" && value !== null) {
                        if (seen.has(value)) return "[cycle]";
                        seen.add(value);
                    }
                    return value;
                });
                entries.push({
                    message,
                    meta: plain === undefined ? [] : JSON.parse(plain)
                });
                log(message, ...meta);
            };
            return true;
        },
        { path, level }
    );
    const entries = () =>
        h.execOnHost(
            peer,
            (sm, args) => {
                const component = args.path.reduce<unknown>(
                    (owner, key) => Reflect.get(owner as object, key),
                    sm
                );
                const logger = Reflect.get(component as object, "logger");
                return (
                    Reflect.get(logger, `recorded-${args.level}-logs`) as {
                        message: string;
                        meta: unknown[];
                    }[]
                ).map((entry) => ({ ...entry }));
            },
            { path, level }
        );
    return {
        entries,
        count: async (message) =>
            (await entries()).filter((entry) => entry.message === message)
                .length,
        restore: async () => {
            await h.execOnHost(
                peer,
                (sm, args) => {
                    const component = args.path.reduce<unknown>(
                        (owner, key) => Reflect.get(owner as object, key),
                        sm
                    );
                    const logger = Reflect.get(component as object, "logger");
                    // the own property shadows the prototype's method
                    Reflect.deleteProperty(logger, args.level);
                    Reflect.deleteProperty(
                        logger,
                        `recorded-${args.level}-logs`
                    );
                    return true;
                },
                { path, level }
            );
        }
    };
}

/** The peer's span of one chain block: the delay of a refused submission's resend. */
export function hostBlockSpanMs(
    h: MathPeerTestHarness,
    peer: HarnessPeer
): Promise<number> {
    return h.execOnHost(peer, (_sm, _args, { Clock }) =>
        Clock.getBlockSpanMs(1)
    );
}

/**
 * Once the latest block is within one block span of the end of the kill
 * period of `forkId` (with `isAfterEnd`, once the period ended), the peer
 * sends the kill of its first stored dispute fraud proof as the resend of
 * one the node refused, right after that read. Returns the read.
 */
export function resendKillInLastBlock(
    h: MathPeerTestHarness,
    peer: HarnessPeer,
    forkId: ForkId,
    { isAfterEnd = false } = {}
) {
    return h.execOnHost(
        peer,
        async (sm, args, { Clock }) => {
            const spanS = BigInt(Math.ceil(Clock.getBlockSpanMs(1) / 1000));
            for (;;) {
                const {
                    windowExists,
                    isExpired,
                    killPeriodEnd,
                    blockTimestamp
                } = await sm.stateChannelManagerContract.isKillPeriodExpired(
                    sm.channelId,
                    args.forkId
                );
                if (
                    args.isAfterEnd
                        ? isExpired
                        : blockTimestamp + spanS >= killPeriodEnd
                ) {
                    const [proof] =
                        sm.storage.disputeFraudProofs.getDisputeFraudProofs();
                    await sm.disputeManager["sendKill"](
                        args.forkId,
                        { dispute: proof.dispute, evidencePeriodEnd: 0 },
                        { isResend: true }
                    );
                    return {
                        windowExists,
                        isExpired,
                        killPeriodEnd: Number(killPeriodEnd),
                        blockTimestamp: Number(blockTimestamp)
                    };
                }
                await new Promise((resolve) => setTimeout(resolve, 50));
            }
        },
        { forkId, isAfterEnd },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
}

/**
 * A three-peer table whose next writer stays silent, so the two other
 * members time it out. The silent peer's reduction timers are held: only the
 * members reduce. Records the members' host errors.
 */
export async function stageSilentWriter(h: MathPeerTestHarness) {
    await h.lifecycle.timeoutSetup(3, 2);
    const sourceForkId = h.activeForkId!;
    const writer = await h
        .control(h.getPeer(0))
        .query.getNextToWrite()
        .request();
    const silent = h.peers.find((peer) => peer.address === writer)!;
    await h.control(silent).stub.stubHoldReductionTasks().request();
    const members = h.peers.filter((peer) => peer.address !== writer);
    const hostErrors: string[] = [];
    const removeListeners = members.map((member) =>
        member.p2pInstance.onHostError((error) =>
            hostErrors.push(error.message)
        )
    );
    return {
        sourceForkId,
        silent,
        members,
        hostErrors,
        stopRecordingHostErrors: () => removeListeners.forEach((r) => r())
    };
}
