/* eslint-disable no-console */
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const { killProcessGroup } = require("./processGroup");
const { threadDump } = require("./threadDump");
const { TaskProcessSampler } = require("./resourceGate");
const {
    TASK_COST_FIRST_SAMPLE_MS,
    TASK_COST_SAMPLE_MS
} = require("./constants");

// A child that goes quiet for this long without exiting gets its threads
// dumped into its log once, so a silent hang leaves evidence of what every
// thread was doing (see threadDump.js). 0 disables.
const SILENT_CHILD_DUMP_MS = Number(
    process.env.TEST_SILENT_CHILD_DUMP_MS ?? 45000
);

// Tracks all spawned test-child processes so teardown can kill any still running.
const liveTaskChildren = new Set();

function createFileOutputSink(logPath, onError = () => {}) {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    const stream = fs.createWriteStream(logPath, { flags: "w" });
    let ended = false;
    let closing;
    stream.on("error", onError);
    return {
        write(_name, data) {
            if (ended) return;
            stream.write(data);
        },
        close() {
            if (closing) return closing;
            ended = true;
            closing = new Promise((resolve) => {
                if (stream.closed) return resolve();
                stream.once("close", resolve);
                stream.end();
            });
            return closing;
        }
    };
}

/** Kill all in-flight test children so they don't thrash a dying node. */
function teardownTaskChildren() {
    for (const c of liveTaskChildren) {
        killProcessGroup(c, "SIGTERM");
    }
}

/** The gap before the next cost sample: doubling up to the steady interval. */
function nextSampleDelayMs(delayMs) {
    return Math.min(delayMs * 2, TASK_COST_SAMPLE_MS);
}

async function runTask(
    cmd,
    args,
    env,
    label,
    output,
    cancellationSignal,
    options = {}
) {
    return new Promise((resolve) => {
        const startedAt = Date.now();
        let stdout = "";
        let stderr = "";
        const streamChildOutput =
            env.STREAM_PARALLEL_CHILD_OUTPUT === "1" ||
            env.STREAM_PARALLEL_CHILD_OUTPUT === "true";

        let infrastructureFailure;
        let cancelled = false;
        let settled = false;
        let killTimer;
        let child;
        let lastOutputAt = Date.now();
        let silenceTimer;
        let silenceDumped = false;

        const failOutput = (error) => {
            infrastructureFailure = `${error.code || "OUTPUT"}: ${error.message}`;
            if (child) terminate();
        };
        const outputSink =
            typeof output === "string"
                ? createFileOutputSink(output, failOutput)
                : output;

        const childEnv = {
            // node's own compile cache is checksummed and written via temp
            // file + rename -> safe to share across parallel children. It lives
            // under node_modules, which yarn pack never walks: a pack of the
            // workspace (the packed-tools test) stats every other directory
            // and fails on a temp file another child renamed meanwhile
            NODE_COMPILE_CACHE: path.resolve(
                "node_modules",
                ".cache",
                "node-compile-cache"
            ),
            ...process.env,
            ...env,
            // Parallel Hardhat processes can read v8-compile-cache's shared
            // BLOB/MAP files while another process rewrites them, crashing V8.
            DISABLE_V8_COMPILE_CACHE: "1"
        };
        for (const [key, value] of Object.entries(childEnv)) {
            if (value === undefined || value === null) {
                delete childEnv[key];
            }
        }

        child = spawn(cmd, args, {
            stdio: ["inherit", "pipe", "pipe"],
            env: childEnv,
            detached: process.platform !== "win32"
        });
        liveTaskChildren.add(child);
        const sampler = new TaskProcessSampler(
            child.pid,
            options.sampleOptions
        );
        sampler.sample();
        let sampleDelayMs = TASK_COST_FIRST_SAMPLE_MS;
        let sampleTimer;
        const scheduleSample = () => {
            sampleTimer = setTimeout(() => {
                sampler.sample();
                sampleDelayMs = nextSampleDelayMs(sampleDelayMs);
                scheduleSample();
            }, sampleDelayMs);
            sampleTimer.unref();
        };
        scheduleSample();

        const terminate = () => {
            killProcessGroup(child, "SIGTERM");
            killTimer = setTimeout(
                () => killProcessGroup(child, "SIGKILL"),
                2000
            );
            killTimer.unref();
        };
        const onAbort = () => {
            cancelled = true;
            terminate();
        };
        if (cancellationSignal?.aborted) onAbort();
        else
            cancellationSignal?.addEventListener("abort", onAbort, {
                once: true
            });

        const writeOutput = (stream, data) => {
            try {
                outputSink.write(stream, data);
            } catch (error) {
                failOutput(error);
            }
        };

        const onStdout = (data) => {
            lastOutputAt = Date.now();
            // Optionally mirror to console
            if (streamChildOutput) {
                process.stdout.write(data);
            }
            writeOutput("stdout", data);
            if (options.captureOutput !== false) stdout += data.toString();
        };

        const onStderr = (data) => {
            lastOutputAt = Date.now();
            // Optionally mirror to console
            if (streamChildOutput) {
                process.stderr.write(data);
            }
            writeOutput("stderr", data);
            if (options.captureOutput !== false) stderr += data.toString();
        };
        child.stdout.on("data", onStdout);
        child.stderr.on("data", onStderr);

        if (SILENT_CHILD_DUMP_MS > 0) {
            silenceTimer = setInterval(async () => {
                if (
                    silenceDumped ||
                    settled ||
                    Date.now() - lastOutputAt < SILENT_CHILD_DUMP_MS
                )
                    return;
                silenceDumped = true;
                const silentForS = Math.round(
                    (Date.now() - lastOutputAt) / 1000
                );
                let dump;
                try {
                    dump = await threadDump(child.pid);
                } catch (error) {
                    dump = `thread dump failed: ${error.message}`;
                }
                if (settled) return;
                writeOutput(
                    "stderr",
                    `\n##SILENT_CHILD_DUMP## ${label}: no output for ${silentForS}s\n${dump}\n##SILENT_CHILD_DUMP_END##\n`
                );
            }, 5000);
            silenceTimer.unref();
        }

        const finish = async (code, signal) => {
            if (settled) return;
            settled = true;
            const durationMs = Date.now() - startedAt;
            clearTimeout(sampleTimer);
            await sampler.inFlight;
            child.stdout.off("data", onStdout);
            child.stderr.off("data", onStderr);
            // The test owns its detached process group. If its leader crashes,
            // remove any infrastructure grandchildren it left behind.
            killProcessGroup(child, "SIGKILL");
            liveTaskChildren.delete(child);
            clearTimeout(killTimer);
            clearInterval(silenceTimer);
            cancellationSignal?.removeEventListener("abort", onAbort);
            await outputSink.close();
            resolve({
                ...sampler.result(durationMs),
                code: code ?? 1,
                label,
                stdout,
                stderr,
                durationMs,
                signal,
                cancelled,
                infrastructureFailure
            });
        };

        child.on("exit", (code, signal) => finish(code, signal));

        child.on("error", (err) => {
            stderr += String(err);
            finish(1);
        });
    });
}

module.exports = {
    nextSampleDelayMs,
    liveTaskChildren,
    teardownTaskChildren,
    createFileOutputSink,
    runTask
};
