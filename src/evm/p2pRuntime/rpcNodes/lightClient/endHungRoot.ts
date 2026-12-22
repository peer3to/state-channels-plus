import { RootHungError, type RemoteRoot } from "@/rpc/internal/RemoteRoot";
import type { LightClientRoot } from "@/rpc/internal/roots/LightClientRoot";
import type { Logger } from "@/utils/logging/Logger";
import { settleBy } from "@/utils/settleBy";

/**
 * A request the light client root has not answered in this many block times
 * has the root pinged. Decided 11 Dec 2026: the same bound a read waits for a
 * node to reach its block.
 */
const ROOT_ANSWER_WAIT_BLOCKS = 4;

/** How many block times a root has to answer a ping. Decided 11 Dec 2026. */
const ROOT_PING_WAIT_BLOCKS = 1;

/**
 * A root that misses this many pings in a row is hung, and ended. One missed
 * ping may be a stall of this thread, whose timer runs before the answer
 * already waiting is read. Decided 22 Dec 2026.
 */
const ROOT_MISSED_PINGS = 2;

/**
 * Watches `request`, sent to `root`, and ends the root if it hangs. A request
 * not settled in {@link ROOT_ANSWER_WAIT_BLOCKS} block times has the root
 * pinged, and again after each such wait while the root answers: a read may
 * wait that long on the nodes. A root that misses {@link ROOT_MISSED_PINGS}
 * pings in a row is hung: an error is logged, and it is closed with the
 * returned `RootHungError`, which rejects every request in flight on it.
 * Undefined when the request settled, the root closed, or `isOver` says that
 * nobody waits here any more.
 */
export async function endHungRoot(
    root: RemoteRoot<LightClientRoot>,
    request: Promise<unknown>,
    {
        blockTimeMs,
        logger,
        isOver = () => false
    }: {
        blockTimeMs: () => number;
        logger: Logger;
        isOver?: () => boolean;
    }
): Promise<RootHungError | undefined> {
    const settled = request.then(
        () => undefined,
        () => undefined
    );
    // a closed root rejects the request itself
    const isDone = () => root.isClosed || isOver();
    while (
        !(await settleBy(
            settled,
            Date.now() + ROOT_ANSWER_WAIT_BLOCKS * blockTimeMs()
        ))
    ) {
        if (isDone()) return undefined;
        if (await answersPing(root, blockTimeMs, isDone)) continue;
        if (isDone()) return undefined;
        logger.error(
            "Light client root did not answer a ping; the nodes answer until a new one starts",
            {
                waitedBlocks:
                    ROOT_ANSWER_WAIT_BLOCKS +
                    ROOT_MISSED_PINGS * ROOT_PING_WAIT_BLOCKS
            }
        );
        const hung = new RootHungError(
            "The light client root did not answer a ping; it was ended"
        );
        root.fail(hung);
        return hung;
    }
    return undefined;
}

/** Whether `root` answers one of {@link ROOT_MISSED_PINGS} pings, each in {@link ROOT_PING_WAIT_BLOCKS} block times. */
async function answersPing(
    root: RemoteRoot<LightClientRoot>,
    blockTimeMs: () => number,
    isDone: () => boolean
): Promise<boolean> {
    for (let ping = 0; ping < ROOT_MISSED_PINGS; ping++) {
        if (isDone()) return false;
        const answered = root.rpc.lightClient
            .ping()
            .request()
            .catch(() => undefined);
        if (
            await settleBy(
                answered,
                Date.now() + ROOT_PING_WAIT_BLOCKS * blockTimeMs()
            )
        )
            return true;
    }
    return false;
}
