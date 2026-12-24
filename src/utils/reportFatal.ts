import { DetachedPromises } from "@/utils/DetachedPromises";

/**
 * Reports `error` to the runtime fatal handler (an unhandled rejection) and
 * returns it for the caller to throw. The report does not depend on the
 * throw, so a catch on the way up cannot swallow the failure.
 */
export function reportFatal<E>(error: E): E {
    DetachedPromises.observe(Promise.reject(error), (failure) => {
        throw failure;
    });
    return error;
}
