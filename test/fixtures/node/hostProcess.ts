// @spec-test-coverage-ignore: runs a fixture host in a child process; executable evidence belongs to its calling test declarations
import { resolveRuntimeModulePath } from "@/utils/moduleLoader/node/resolveRuntimeModulePath";
import { spawn } from "node:child_process";

/**
 * Runs `host`, a source module or its compiled twin when the suite runs under
 * dist/, in a child process until it exits, so that an abort of the whole
 * process shows as a signal instead of ending the test runner. A host still
 * running after `deadlineMs` is killed and fails the call.
 */
export async function runHostProcess(
    host: string,
    deadlineMs: number
): Promise<{ code: number | null; signal: string | null; output: string }> {
    const hostPath = resolveRuntimeModulePath(host);
    // Only the source host needs the TypeScript loaders.
    const execArgv = hostPath.endsWith(".ts")
        ? [
              "-r",
              require.resolve("ts-node/register/transpile-only"),
              "-r",
              require.resolve("tsconfig-paths/register")
          ]
        : [];
    const child = spawn(process.execPath, [...execArgv, hostPath], {
        stdio: ["ignore", "pipe", "inherit"]
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();
    });
    let deadline: NodeJS.Timeout | undefined;
    try {
        const [code, signal] = await Promise.race([
            new Promise<[number | null, string | null]>((resolve) =>
                child.once("close", (exitCode, exitSignal) =>
                    resolve([exitCode, exitSignal])
                )
            ),
            new Promise<never>((_, reject) => {
                deadline = setTimeout(
                    () =>
                        reject(
                            new Error(`host did not exit; it wrote: ${output}`)
                        ),
                    deadlineMs
                );
            })
        ]);
        return { code, signal, output };
    } finally {
        clearTimeout(deadline);
        // A hung host must not keep its worker and socket alive after the test.
        if (child.exitCode === null && child.signalCode === null)
            child.kill("SIGKILL");
    }
}
