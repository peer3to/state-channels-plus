// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import { setImmediate } from "node:timers";
import { MessagePort } from "node:worker_threads";

/**
 * Runs `then` once, after the next message naming `text` was sent on a message
 * port of this thread: at the end of the event loop's turn, so that expired
 * timers run before an answer that came meanwhile is read. Resolves once
 * `then` returned.
 */
export function afterPortMessage(
    text: string,
    then: () => void
): Promise<void> {
    const { postMessage } = MessagePort.prototype;
    return new Promise((resolve) => {
        MessagePort.prototype.postMessage = function (
            ...args: Parameters<MessagePort["postMessage"]>
        ) {
            postMessage.apply(this, args);
            if (!isNaming(args[0], text)) return;
            MessagePort.prototype.postMessage = postMessage;
            setImmediate(() => {
                then();
                resolve();
            });
        };
    });
}

/** Keeps when each message naming `text` is sent on this thread's message ports, until `stop`. */
export function watchPortMessages(text: string): {
    sentAt: readonly number[];
    stop: () => void;
} {
    const { postMessage } = MessagePort.prototype;
    const sentAt: number[] = [];
    MessagePort.prototype.postMessage = function (
        ...args: Parameters<MessagePort["postMessage"]>
    ) {
        postMessage.apply(this, args);
        if (isNaming(args[0], text)) sentAt.push(Date.now());
    };
    return {
        sentAt,
        stop: () => {
            MessagePort.prototype.postMessage = postMessage;
        }
    };
}

function isNaming(message: unknown, text: string): boolean {
    const sent =
        typeof message === "string" ? message : JSON.stringify(message);
    return sent.includes(text);
}
