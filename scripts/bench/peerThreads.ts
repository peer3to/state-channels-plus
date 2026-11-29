/**
 * The capacity driver's peer threads (capacityPeers.ts), on this machine or on
 * other hosts. Both answer the same messages: `add`, `take` and `stop`.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { Worker } from "node:worker_threads";

/** A thread hosting peers, wherever it runs. */
export type PeerThread = {
    ask<T>(message: unknown): Promise<T>;
    close(): Promise<void>;
};

/** The prefix of the lines a peer host answers with on its standard output. */
export const PEER_HOST_LINE = "@@peer ";

/** How long a peer host may take to answer one message before the request fails. */
const ASK_TIMEOUT_MS = 180_000;

/** A worker thread hosting peers, and a way to wait for its next answer. */
export class PeerWorker implements PeerThread {
    readonly worker: Worker;
    private readonly waiting: {
        resolve: (message: { type: string }) => void;
        reject: (error: Error) => void;
    }[] = [];
    /** Why the worker ended; every later request fails with it. */
    private ended: Error | undefined;

    constructor(nodeUrl: string) {
        this.worker = new Worker(require.resolve("./capacityPeers.ts"), {
            workerData: { nodeUrl },
            execArgv: [
                "-r",
                "ts-node/register/transpile-only",
                "-r",
                "tsconfig-paths/register"
            ],
            env: { ...process.env, TS_NODE_PROJECT: "tsconfig.json" }
        });
        this.worker.on("message", (message: { type: string }) =>
            this.waiting.shift()?.resolve(message)
        );
        // a worker that died answers nothing more: fail what waits, and every
        // later request
        this.worker.on("error", (error) => this.end(error));
        this.worker.on("exit", (code) =>
            this.end(new Error(`peer worker exited with ${code}`))
        );
    }

    ask<T>(message: unknown): Promise<T> {
        if (this.ended) return Promise.reject(this.ended);
        return new Promise((resolve, reject) => {
            const waiter = {
                resolve: (answer: { type: string }) => {
                    clearTimeout(timer);
                    resolve(answer as T);
                },
                reject: (error: Error) => {
                    clearTimeout(timer);
                    reject(error);
                }
            };
            const timer = setTimeout(() => {
                this.waiting.splice(this.waiting.indexOf(waiter), 1);
                reject(
                    new Error(
                        `peer worker gave no answer within ${ASK_TIMEOUT_MS} ms`
                    )
                );
            }, ASK_TIMEOUT_MS);
            this.waiting.push(waiter);
            this.worker.postMessage(message);
        });
    }

    async close(): Promise<void> {
        // a worker that already ended has nothing to stop
        await this.ask({ type: "stop" }).catch(() => undefined);
        await this.worker.terminate();
    }

    private end(error: Error): void {
        this.ended ??= error;
        for (const { reject } of this.waiting.splice(0)) reject(error);
    }
}

/**
 * Peer threads on another host: `capacityPeerHost.ts` started there over ssh,
 * which relays each message to its thread and the answer back as a line.
 */
export class PeerHost {
    readonly threads: PeerThread[];
    private readonly child: ChildProcessWithoutNullStreams;
    // request id -> what waits for its answer
    private readonly waiting = new Map<
        number,
        { resolve: (answer: unknown) => void; reject: (error: Error) => void }
    >();
    private nextId = 0;
    /** Why the host's process ended; every later request fails with it. */
    private ended: Error | undefined;
    private readonly exited: Promise<void>;

    private constructor(
        host: string,
        { dir, node, nodeUrl, threads }: PeerHostOptions
    ) {
        this.child = spawn("ssh", [
            "-o",
            "BatchMode=yes",
            host,
            `cd ${dir} && ulimit -n 65536 && TS_NODE_PROJECT=tsconfig.json exec ${node} ` +
                "-r ts-node/register/transpile-only -r tsconfig-paths/register " +
                `scripts/bench/capacityPeerHost.ts ${nodeUrl} ${threads}`
        ]);
        this.child.stderr.pipe(process.stderr);
        this.exited = new Promise((resolve) =>
            this.child.once("exit", (code) => {
                // a host that died answers nothing more: fail what waits, and
                // every later request
                this.ended = new Error(`peer host ${host} exited with ${code}`);
                for (const { reject } of this.waiting.values())
                    reject(this.ended);
                this.waiting.clear();
                resolve();
            })
        );
        createInterface({ input: this.child.stdout }).on("line", (line) => {
            if (!line.startsWith(PEER_HOST_LINE)) return;
            const { id, answer } = JSON.parse(
                line.slice(PEER_HOST_LINE.length)
            ) as { id: number; answer: unknown };
            const waiter = this.waiting.get(id);
            this.waiting.delete(id);
            waiter?.resolve(answer);
        });
        this.threads = Array.from({ length: threads }, (_, thread) => ({
            ask: <T>(message: unknown) => this.ask<T>(thread, message),
            close: async () => {
                await this.ask(thread, { type: "stop" });
            }
        }));
    }

    static start(host: string, options: PeerHostOptions): PeerHost {
        return new PeerHost(host, options);
    }

    /** Ends the host's process once its threads stopped. */
    async close(): Promise<void> {
        this.child.stdin.end();
        await this.exited;
    }

    private ask<T>(thread: number, message: unknown): Promise<T> {
        if (this.ended) return Promise.reject(this.ended);
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.waiting.delete(id);
                reject(
                    new Error(
                        `peer host gave no answer within ${ASK_TIMEOUT_MS} ms`
                    )
                );
            }, ASK_TIMEOUT_MS);
            this.waiting.set(id, {
                resolve: (answer) => {
                    clearTimeout(timer);
                    resolve(answer as T);
                },
                reject: (error) => {
                    clearTimeout(timer);
                    reject(error);
                }
            });
            this.child.stdin.write(
                JSON.stringify({ id, thread, message }) + "\n"
            );
        });
    }
}

type PeerHostOptions = {
    /** The state-channels-plus checkout on the host. */
    dir: string;
    /** The host's node.js binary. */
    node: string;
    /** The RPC node as the host reaches it. */
    nodeUrl: string;
    threads: number;
};
