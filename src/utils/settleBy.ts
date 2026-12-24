/**
 * Settles with `work`, or at `deadlineMs` (epoch milliseconds) while it still runs; work still
 * running at the deadline is left to finish unawaited. Whether `work` settled in time.
 */
export async function settleBy(
    work: Promise<unknown>,
    deadlineMs: number
): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            work.then(() => true),
            new Promise<boolean>((resolve) => {
                timer = setTimeout(
                    () => resolve(false),
                    Math.max(0, deadlineMs - Date.now())
                );
            })
        ]);
    } finally {
        clearTimeout(timer);
    }
}
