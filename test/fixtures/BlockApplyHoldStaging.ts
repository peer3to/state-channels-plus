// @spec-test-coverage-ignore: block-apply hold staging for an explicit BlockProductionService declaration
import type { MathPeerTestHarness } from "./MathPeerTestHarness";

type HarnessPeer = ReturnType<MathPeerTestHarness["getPeer"]>;

/**
 * Parks the next block that enters the peer's pipeline at its execution
 * boundary: the state mutex is taken for the hold as the pipeline is
 * entered, so the block waits behind it, past every queue step, while work
 * outside the state mutex runs on. `isHeld` is true once the hold owns the
 * mutex; `release` frees it (and disarms an unused hold), once.
 */
export async function holdNextBlockApply(
    h: MathPeerTestHarness,
    peer: HarnessPeer
): Promise<{
    isHeld: () => Promise<boolean>;
    release: () => Promise<void>;
}> {
    await h.execOnHost(peer, (sm) => {
        const ingest = sm.blockIngestService;
        const hold: { locked?: Promise<void> } = {};
        Reflect.set(sm, "heldBlockApply", hold);
        ingest.onBlockConfirmation = (...args) => {
            Reflect.deleteProperty(ingest, "onBlockConfirmation");
            hold.locked = sm.mutex.lock({ taskName: "heldBlockApply" });
            return ingest.onBlockConfirmation(...args);
        };
    });
    return {
        isHeld: () =>
            h.execOnHost(
                peer,
                (sm) =>
                    Reflect.get(sm, "heldBlockApply")?.locked !== undefined &&
                    Reflect.get(sm.mutex, "taskName") === "heldBlockApply"
            ),
        release: () =>
            h.execOnHost(peer, async (sm) => {
                const hold: { locked?: Promise<void> } | undefined =
                    Reflect.get(sm, "heldBlockApply");
                Reflect.deleteProperty(sm, "heldBlockApply");
                Reflect.deleteProperty(
                    sm.blockIngestService,
                    "onBlockConfirmation"
                );
                if (!hold?.locked) return;
                await hold.locked;
                sm.mutex.unlock();
            })
    };
}

/**
 * Parks the peer's next application transaction after its stamp, before
 * block production (`playTransaction`) takes the state mutex. `heldHeight`
 * is the height it was stamped with once parked; `release` lets it on (and
 * disarms an unused hold), once.
 */
export async function holdNextPlayTransaction(
    h: MathPeerTestHarness,
    peer: HarnessPeer
): Promise<{
    heldHeight: () => Promise<number | null>;
    release: () => Promise<void>;
}> {
    await h.execOnHost(peer, (sm) => {
        const production = sm.blockProductionService;
        const hold: {
            height?: number;
            release?: () => void;
            released?: Promise<void>;
        } = {};
        hold.released = new Promise<void>((resolve) => {
            hold.release = resolve;
        });
        Reflect.set(sm, "heldPlayTransaction", hold);
        production.playTransaction = async (...args) => {
            Reflect.deleteProperty(production, "playTransaction");
            hold.height = Number(args[0].header.transactionCnt);
            await hold.released;
            return production.playTransaction(...args);
        };
    });
    return {
        heldHeight: () =>
            h.execOnHost(
                peer,
                (sm) => Reflect.get(sm, "heldPlayTransaction")?.height ?? null
            ),
        release: () =>
            h.execOnHost(peer, (sm) => {
                const hold: { release?: () => void } | undefined = Reflect.get(
                    sm,
                    "heldPlayTransaction"
                );
                Reflect.deleteProperty(sm, "heldPlayTransaction");
                Reflect.deleteProperty(
                    sm.blockProductionService,
                    "playTransaction"
                );
                hold?.release?.();
            })
    };
}
