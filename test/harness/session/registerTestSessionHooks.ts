// @spec-test-coverage-ignore: shared hook wiring exercised by mapped TestSession and full-flow tests

import { TestSession } from "./TestSession";
import { PeerIdentityExecutionContext } from "../core/peerErrorAttribution";
import { DetachedPromises, maybeStampErrorWithPeerAddress } from "@/utils";

type TestSessionClass = typeof TestSession;

Error.stackTraceLimit = Infinity;

// Detached-promise lifecycle traces are debug-only; show them only at verbose+
// log levels so a normal run shows just the mocha output.
function hookTrace(message: string): void {
    const level = process.env.LOG_LEVEL;
    if (level === "verbose" || level === "debug") {
        console.trace(message);
    }
}

declare global {
    var __peer3SessionHooksRegistered__: boolean | undefined;

    var __peer3UnhandledRejectionHookRegistered__: boolean | undefined;
}

export function registerTestSessionHooks(testSession: TestSessionClass): void {
    if (
        typeof process !== "undefined" &&
        typeof process.prependListener === "function" &&
        !globalThis.__peer3UnhandledRejectionHookRegistered__
    ) {
        globalThis.__peer3UnhandledRejectionHookRegistered__ = true;

        // Stamp detached rejections with the inline peer they originated on.
        PeerIdentityExecutionContext.installDetachedPromiseRejectionStamping();

        process.prependListener("unhandledRejection", (reason) => {
            const error =
                reason instanceof Error ? reason : new Error(String(reason));
            maybeStampErrorWithPeerAddress(
                error,
                PeerIdentityExecutionContext.getPeerAddressOfCurrentAsyncContext()
            );
            testSession.setFirstDetachedError(error);
        });
    }

    if (
        typeof beforeEach === "function" &&
        typeof afterEach === "function" &&
        !globalThis.__peer3SessionHooksRegistered__
    ) {
        globalThis.__peer3SessionHooksRegistered__ = true;

        beforeEach(async function () {
            this.timeout(120000);
            await testSession.reset();
        });

        afterEach(async function () {
            this.timeout(120000);
            let comparedReadFailure: Error | undefined;
            if (this.currentTest?.state === "passed") {
                hookTrace(
                    "Test passed - awaiting any detached promises to surface before finishing test!"
                );
                // Settle host-side detached work over the port first (uniform
                // whether a peer's host is inline, in a worker, or remote), then
                // drain the orchestrator's own realm. Host rejections surface via
                // the same first-detached-error channel.
                await testSession.settleDetached({ throwOnError: false });
                hookTrace("All detached promises settled for passing test.");
                // a passing test fails when its light client answered a
                // compared read otherwise than the node
                // a check that fails itself fails the test once the session is cleared
                comparedReadFailure = await testSession
                    .comparedReadFailure()
                    .catch((error: unknown) =>
                        error instanceof Error
                            ? error
                            : new Error(String(error))
                    );
            }
            DetachedPromises.clear();
            const firstDetachedError = testSession.consumeDetachedFailure();
            const sessionFailure = firstDetachedError ?? comparedReadFailure;

            if (this.currentTest?.state === "failed" || sessionFailure) {
                hookTrace("Test failed - trying to upload logs!");
                const h = testSession.getHarness();
                // The harness explicitly triggers each independent peer root below.
                h.peers.forEach((peer, index) => {
                    peer.logger.warn(
                        `FAILED (Peer ${index}): ${this.currentTest?.title}`,
                        {
                            testError: this.currentTest?.err || "N/A",
                            firstDetachedError: firstDetachedError || "N/A",
                            comparedReadFailure: comparedReadFailure || "N/A"
                        }
                    );
                });
                const promise = h.uploadLogs(
                    `FAILED (Harness): ${this.currentTest?.title}`,
                    {
                        testError: this.currentTest?.err || "N/A",
                        firstDetachedError: firstDetachedError || "N/A",
                        comparedReadFailure: comparedReadFailure || "N/A"
                    }
                );
                DetachedPromises.collect(promise);
            }
            await DetachedPromises.awaitAllAndClear();
            hookTrace(
                "Test afterEach completed - all detached promises settled"
            );
            await testSession.clear();
            if (sessionFailure) throw sessionFailure;
            hookTrace("Test afterEach DONE");
        });
    }
}
