// @spec-test-coverage-ignore: developer test-orchestration tooling; not protocol behavior, no specification or implementation IDs apply
import {
    CHROMIUM_MOCHA_TASKS,
    LIGHT_CLIENT_MOCHA_TASKS,
    MIXED_TIER_TASKS,
    runAgainstProtocolWorkers,
    sortedLabels,
    workerNamed
} from "@test/fixtures/distributed/protocolWorker";
import { expect } from "chai";

const {
    assertCompatibleWorkerProtocol
} = require("../../scripts/e2e-parallel/distributed/orchestrator.js");
const {
    DISTRIBUTED_PROTOCOL_VERSION,
    MIN_COMPATIBLE_DISTRIBUTED_PROTOCOL,
    minimumProtocolForTask,
    runnersForDistributedProtocol,
    workerCanRunTask
} = require("../../scripts/e2e-parallel/distributed/protocol.js");

describe("distributed mixed-protocol pool", function () {
    it("a pool of protocol 13 and 14 hosts runs browser tasks only on the 14 host and the rest on both", async function () {
        const run = await runAgainstProtocolWorkers([
            { name: "host-13", distributedProtocol: 13 },
            {
                name: "host-14",
                distributedProtocol: 14,
                // Keep the run open until the 13 host, leased under its own
                // derived manifest, has run a task too.
                holdFirstResultUntil: { worker: "host-13", labels: 1 }
            }
        ]);
        expect(run.failure).to.equal(null);
        const host13 = workerNamed(run.workers, "host-13");
        expect(host13.labels).to.not.be.empty;
        const host14 = workerNamed(run.workers, "host-14");
        expect(host13.runners).to.not.include("browser");
        expect(
            host14.runners.filter((runner) => runner === "browser")
        ).to.have.length(2);
        expect(
            sortedLabels(
                [...host13.labels, ...host14.labels].filter(
                    (label, index, all) => all.indexOf(label) === index
                )
            )
        ).to.deep.equal(
            sortedLabels([
                "hardhat one",
                "hardhat two",
                "forge one",
                "browser gate one",
                "browser gate two"
            ])
        );
        expect({
            completed: run.result.completed,
            skipped: run.result.skipped.length,
            failed: run.result.failed.length
        }).to.deep.equal({ completed: 5, skipped: 0, failed: 0 });
        // Each host is offered the workspace under its own protocol.
        expect([host13.offeredProtocol, host14.offeredProtocol]).to.deep.equal([
            13, 14
        ]);
        // The manifest derived for 13 still builds its delta, yet keeps the
        // orchestrator's workspace root off the wire.
        expect({
            hasRoot: "localWorkspaceRoot" in host13.offeredManifest!,
            leaksRoot: JSON.stringify(host13.offeredManifest).includes(run.root)
        }).to.deep.equal({ hasRoot: false, leaksRoot: false });
    });

    it("a pool of only protocol 13 hosts runs hardhat and forge and skips browser tasks with a notice, without failing", async function () {
        const run = await runAgainstProtocolWorkers([
            { name: "host-13", distributedProtocol: 13 }
        ]);
        expect(run.failure).to.equal(null);
        expect(
            sortedLabels(workerNamed(run.workers, "host-13").labels)
        ).to.deep.equal(
            sortedLabels(["hardhat one", "hardhat two", "forge one"])
        );
        expect({
            completed: run.result.completed,
            skipped: run.result.skipped.map(
                (task: { label: string }) => task.label
            ),
            failed: run.result.failed.length
        }).to.deep.equal({
            completed: 3,
            skipped: ["browser gate one", "browser gate two"],
            failed: 0
        });
        const notice = run.warnings.join("\n");
        expect(notice).to.include(
            "Skipping 2 browser task(s): no connected worker supports the browser runner; a worker host on distributed protocol 14 or newer runs them."
        );
        expect(notice).to.include("browser gate one");
        expect(run.summary).to.include("> [!WARNING]");
        expect(run.summary).to.include("Skipping 2 browser task(s)");
    });

    it("a pool of only protocol 14 hosts runs every tier and skips nothing", async function () {
        const run = await runAgainstProtocolWorkers([
            { name: "host-14", distributedProtocol: 14 }
        ]);
        expect(run.failure).to.equal(null);
        expect(
            sortedLabels(workerNamed(run.workers, "host-14").labels)
        ).to.deep.equal(
            sortedLabels([
                "hardhat one",
                "hardhat two",
                "forge one",
                "browser gate one",
                "browser gate two"
            ])
        );
        expect(run.result.skipped).to.deep.equal([]);
        expect(run.warnings.join("\n")).to.not.include("Skipping");
        expect(run.summary).to.equal("");
    });

    it("a pool of protocol 13 and 14 hosts hands Mocha tasks marked for the browser runner only to the 14 host", async function () {
        const run = await runAgainstProtocolWorkers(
            [
                { name: "host-13", distributedProtocol: 13 },
                { name: "host-14", distributedProtocol: 14 }
            ],
            { tasks: [...MIXED_TIER_TASKS, ...CHROMIUM_MOCHA_TASKS] }
        );
        expect(run.failure).to.equal(null);
        const marked = CHROMIUM_MOCHA_TASKS.map((task) => task.label);
        expect(
            workerNamed(run.workers, "host-13").labels.filter((label) =>
                marked.includes(label)
            )
        ).to.deep.equal([]);
        expect(
            sortedLabels(
                workerNamed(run.workers, "host-14").labels.filter((label) =>
                    marked.includes(label)
                )
            )
        ).to.deep.equal(sortedLabels(marked));
        expect({
            completed: run.result.completed,
            skipped: run.result.skipped.length,
            failed: run.result.failed.length
        }).to.deep.equal({ completed: 8, skipped: 0, failed: 0 });
    });

    it("a pool of only protocol 13 hosts skips Mocha tasks marked for the browser runner with a notice, without failing", async function () {
        const run = await runAgainstProtocolWorkers(
            [{ name: "host-13", distributedProtocol: 13 }],
            { tasks: [...MIXED_TIER_TASKS, ...CHROMIUM_MOCHA_TASKS] }
        );
        expect(run.failure).to.equal(null);
        expect(
            sortedLabels(workerNamed(run.workers, "host-13").labels)
        ).to.deep.equal(
            sortedLabels(["hardhat one", "hardhat two", "forge one"])
        );
        expect({
            completed: run.result.completed,
            skipped: sortedLabels(
                run.result.skipped.map((task: { label: string }) => task.label)
            ),
            failed: run.result.failed.length
        }).to.deep.equal({
            completed: 3,
            skipped: sortedLabels([
                "browser gate one",
                "browser gate two",
                ...CHROMIUM_MOCHA_TASKS.map((task) => task.label)
            ]),
            failed: 0
        });
        const notice = run.warnings.join("\n");
        expect(notice).to.include(
            "Skipping 3 hardhat task(s) that need browser: no connected worker supports the browser runner; a worker host on distributed protocol 14 or newer runs them."
        );
        expect(notice).to.include("chromium mocha 1");
        expect(run.summary).to.include(
            "Skipping 3 hardhat task(s) that need browser"
        );
    });

    it("fails a marked Mocha task, rather than skipping it, when the only 14 host leaves mid-attempt", async function () {
        const [marked] = CHROMIUM_MOCHA_TASKS;
        const run = await runAgainstProtocolWorkers(
            [
                { name: "host-13", distributedProtocol: 13 },
                {
                    name: "host-14",
                    distributedProtocol: 14,
                    leaseSteps: ["leave-on-first-task"]
                }
            ],
            // The marked task first, so it is the 14 host's first assignment.
            { tasks: [marked, ...MIXED_TIER_TASKS.slice(0, 3)] }
        );
        expect(run.failure).to.equal(null);
        expect({
            host14: workerNamed(run.workers, "host-14").labels,
            completed: run.result.completed,
            skipped: run.result.skipped.length,
            failed: run.result.failed.map(
                (task: {
                    label: string;
                    infrastructureFailure: boolean;
                    infrastructureDiagnostics: string[];
                }) => ({
                    label: task.label,
                    infrastructureFailure: task.infrastructureFailure,
                    diagnostics: task.infrastructureDiagnostics
                })
            )
        }).to.deep.equal({
            host14: [marked.label],
            completed: 4,
            skipped: 0,
            failed: [
                {
                    label: marked.label,
                    infrastructureFailure: true,
                    diagnostics: [
                        "Its attempt was lost with the worker, and no connected worker can run it"
                    ]
                }
            ]
        });
    });

    it("waits out the discovery window for a 14 host that connects after the 13 host has finished its tasks", async function () {
        const run = await runAgainstProtocolWorkers(
            [
                { name: "host-13", distributedProtocol: 13 },
                {
                    name: "host-14",
                    distributedProtocol: 14,
                    joinAfter: { worker: "host-13", labels: 3 }
                }
            ],
            { tasks: [...MIXED_TIER_TASKS, ...CHROMIUM_MOCHA_TASKS] }
        );
        expect(run.failure).to.equal(null);
        expect({
            host13: sortedLabels(workerNamed(run.workers, "host-13").labels),
            host14: sortedLabels(workerNamed(run.workers, "host-14").labels),
            completed: run.result.completed,
            skipped: run.result.skipped.length,
            failed: run.result.failed.length
        }).to.deep.equal({
            host13: sortedLabels(["hardhat one", "hardhat two", "forge one"]),
            host14: sortedLabels([
                "browser gate one",
                "browser gate two",
                ...CHROMIUM_MOCHA_TASKS.map((task) => task.label)
            ]),
            completed: 8,
            skipped: 0,
            failed: 0
        });
    });

    it("lets a worker run a task only when its protocol lists the task's runner and every runner the task requires", function () {
        const runners13 = runnersForDistributedProtocol(13);
        const runners14 = runnersForDistributedProtocol(14);
        const marked = { runner: "hardhat", requires: ["browser"] };
        const plain = { label: "plain" };
        const gate = { runner: "browser" };
        expect({
            markedOn13: workerCanRunTask(runners13, marked),
            markedOn14: workerCanRunTask(runners14, marked),
            plainOn13: workerCanRunTask(runners13, plain),
            gateOn13: workerCanRunTask(runners13, gate),
            gateOn14: workerCanRunTask(runners14, gate)
        }).to.deep.equal({
            markedOn13: false,
            markedOn14: true,
            plainOn13: true,
            gateOn13: false,
            gateOn14: true
        });
    });

    it("lets only a protocol 17 worker run a task that requires lightClient", function () {
        const lightClient = { runner: "hardhat", requires: ["lightClient"] };
        expect({
            on15: workerCanRunTask(
                runnersForDistributedProtocol(15),
                lightClient
            ),
            on16: workerCanRunTask(
                runnersForDistributedProtocol(16),
                lightClient
            ),
            on17: workerCanRunTask(
                runnersForDistributedProtocol(17),
                lightClient
            ),
            minimum: minimumProtocolForTask(lightClient)
        }).to.deep.equal({ on15: false, on16: false, on17: true, minimum: 17 });
        // 17 keeps every runner 14 to 16 have.
        expect([...runnersForDistributedProtocol(17)].sort()).to.deep.equal([
            "browser",
            "forge",
            "hardhat",
            "lightClient"
        ]);
    });

    it("a --parachain run that forwards PEER3_NODE_LIGHT_CLIENT=1 refuses a protocol 16 host and runs every task on the 17 host", async function () {
        const run = await runAgainstProtocolWorkers(
            [
                { name: "host-16", distributedProtocol: 16 },
                { name: "host-17", distributedProtocol: 17 }
            ],
            {
                tasks: [...MIXED_TIER_TASKS, ...LIGHT_CLIENT_MOCHA_TASKS],
                run: {
                    baseEnv: { PARACHAIN: "1", PEER3_NODE_LIGHT_CLIENT: "1" }
                }
            }
        );
        expect(run.failure).to.equal(null);
        expect({
            host16: workerNamed(run.workers, "host-16").labels,
            host17: sortedLabels(workerNamed(run.workers, "host-17").labels),
            completed: run.result.completed,
            skipped: run.result.skipped.length,
            failed: run.result.failed.length
        }).to.deep.equal({
            host16: [],
            host17: sortedLabels(
                [...MIXED_TIER_TASKS, ...LIGHT_CLIENT_MOCHA_TASKS].map(
                    (task) => task.label
                )
            ),
            completed: 7,
            skipped: 0,
            failed: 0
        });
        expect(run.warnings.join("\n")).to.include(
            "Ignoring worker host-16: Light client run: this --parachain run forwards PEER3_NODE_LIGHT_CLIENT=1, so every slot node starts with --light-client, which needs a worker host on distributed protocol 17 or newer; worker host provides 16."
        );
    });

    it("refuses a host below protocol 17 only when the run forwards PEER3_NODE_LIGHT_CLIENT=1 with --parachain", function () {
        const accepts = (
            distributedProtocol: number,
            baseEnv: Record<string, string>
        ) => {
            try {
                assertCompatibleWorkerProtocol(
                    { distributedProtocol },
                    baseEnv
                );
                return true;
            } catch {
                return false;
            }
        };
        const both = { PARACHAIN: "1", PEER3_NODE_LIGHT_CLIENT: "1" };
        expect({
            plainOn16: accepts(16, {}),
            parachainOn16: accepts(16, { PARACHAIN: "1" }),
            hardhatLightClientOn16: accepts(16, {
                PEER3_NODE_LIGHT_CLIENT: "1"
            }),
            switchOffOn16: accepts(16, {
                PARACHAIN: "1",
                PEER3_NODE_LIGHT_CLIENT: "0"
            }),
            bothOn13: accepts(13, both),
            bothOn15: accepts(15, both),
            bothOn16: accepts(16, both),
            bothOn17: accepts(17, both)
        }).to.deep.equal({
            plainOn16: true,
            parachainOn16: true,
            hardhatLightClientOn16: true,
            switchOffOn16: true,
            bothOn13: false,
            bothOn15: false,
            bothOn16: false,
            bothOn17: true
        });
    });

    it("a pool of protocol 15, 16 and 17 hosts hands Mocha tasks marked for lightClient only to the 17 host", async function () {
        const run = await runAgainstProtocolWorkers(
            [
                { name: "host-15", distributedProtocol: 15 },
                { name: "host-16", distributedProtocol: 16 },
                { name: "host-17", distributedProtocol: 17 }
            ],
            { tasks: [...MIXED_TIER_TASKS, ...LIGHT_CLIENT_MOCHA_TASKS] }
        );
        expect(run.failure).to.equal(null);
        const marked = LIGHT_CLIENT_MOCHA_TASKS.map((task) => task.label);
        const markedOn = (host: string) =>
            sortedLabels(
                workerNamed(run.workers, host).labels.filter((label) =>
                    marked.includes(label)
                )
            );
        expect({
            on15: markedOn("host-15"),
            on16: markedOn("host-16"),
            on17: markedOn("host-17")
        }).to.deep.equal({ on15: [], on16: [], on17: sortedLabels(marked) });
        expect({
            completed: run.result.completed,
            skipped: run.result.skipped.length,
            failed: run.result.failed.length
        }).to.deep.equal({ completed: 7, skipped: 0, failed: 0 });
    });

    it("a pool of protocol 15 and 16 hosts skips Mocha tasks marked for lightClient with a notice, without failing", async function () {
        const run = await runAgainstProtocolWorkers(
            [
                { name: "host-15", distributedProtocol: 15 },
                { name: "host-16", distributedProtocol: 16 }
            ],
            { tasks: [...MIXED_TIER_TASKS, ...LIGHT_CLIENT_MOCHA_TASKS] }
        );
        expect(run.failure).to.equal(null);
        const marked = LIGHT_CLIENT_MOCHA_TASKS.map((task) => task.label);
        for (const host of ["host-15", "host-16"]) {
            expect(
                workerNamed(run.workers, host).labels.filter((label) =>
                    marked.includes(label)
                )
            ).to.deep.equal([]);
        }
        expect({
            completed: run.result.completed,
            skipped: sortedLabels(
                run.result.skipped.map((task: { label: string }) => task.label)
            ),
            failed: run.result.failed.length
        }).to.deep.equal({
            completed: 5,
            skipped: sortedLabels(marked),
            failed: 0
        });
        const notice = run.warnings.join("\n");
        expect(notice).to.include(
            "Skipping 2 hardhat task(s) that need lightClient: no connected worker provides lightClient; a worker host on distributed protocol 17 or newer runs them."
        );
        expect(notice).to.include("light client mocha 1");
    });

    it("rejects a worker host older than the minimum or newer than the orchestrator", function () {
        const accepted = `${MIN_COMPATIBLE_DISTRIBUTED_PROTOCOL}-${DISTRIBUTED_PROTOCOL_VERSION}`;
        expect(() =>
            assertCompatibleWorkerProtocol({
                distributedProtocol: MIN_COMPATIBLE_DISTRIBUTED_PROTOCOL - 1
            })
        ).to.throw(
            `Distributed worker protocol mismatch: orchestrator accepts ${accepted}, worker host provides ${MIN_COMPATIBLE_DISTRIBUTED_PROTOCOL - 1}`
        );
        expect(() =>
            assertCompatibleWorkerProtocol({
                distributedProtocol: DISTRIBUTED_PROTOCOL_VERSION + 1
            })
        ).to.throw(
            `Distributed worker protocol mismatch: orchestrator accepts ${accepted}, worker host provides ${DISTRIBUTED_PROTOCOL_VERSION + 1}`
        );
        expect(() => assertCompatibleWorkerProtocol({})).to.throw(
            "worker host provides none"
        );
        expect([
            ...assertCompatibleWorkerProtocol({ distributedProtocol: 13 })
        ]).to.deep.equal(["hardhat", "forge"]);
    });
});
