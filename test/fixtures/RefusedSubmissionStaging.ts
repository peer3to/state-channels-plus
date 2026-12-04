// @spec-test-coverage-ignore: log probe and resend delay for the reduce, dispute upload and kill the node refuses at submission
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";

type HarnessPeer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** One `info` entry of a component's logger: its message and metadata. */
export type RecordedInfoLog = { message: string; meta: unknown[] };

/**
 * Record-only probe on the `info` entries of the logger of the component
 * `path` reaches from the peer's state manager (e.g.
 * `["reductionManager", "reductionExecutor"]`): every entry is still logged.
 * Returns the entries in order, the count of those with `message`, and the
 * restore.
 */
export async function recordInfoLogs(
    h: MathPeerTestHarness,
    peer: HarnessPeer,
    path: string[]
): Promise<{
    entries: () => Promise<RecordedInfoLog[]>;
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
            const logger = Reflect.get(component as object, "logger") as {
                info: (message: string, ...meta: unknown[]) => void;
            };
            const info = logger.info.bind(logger);
            const entries: { message: string; meta: unknown[] }[] = [];
            Reflect.set(logger, "recordedInfoLogs", entries);
            logger.info = (message: string, ...meta: unknown[]) => {
                entries.push({ message, meta });
                info(message, ...meta);
            };
            return true;
        },
        { path }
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
                    Reflect.get(logger, "recordedInfoLogs") as {
                        message: string;
                        meta: unknown[];
                    }[]
                ).map((entry) => ({ ...entry }));
            },
            { path }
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
                    Reflect.deleteProperty(logger, "info");
                    Reflect.deleteProperty(logger, "recordedInfoLogs");
                    return true;
                },
                { path }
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
