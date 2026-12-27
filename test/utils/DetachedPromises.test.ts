import { DetachedPromises } from "@/utils/DetachedPromises";
import { expect } from "chai";

describe("DetachedPromises.observe", function () {
    it("collects fulfilled work without calling the error route", async function () {
        let routed = false;
        DetachedPromises.observe(Promise.resolve(7), () => {
            routed = true;
        });
        const results = await DetachedPromises.awaitAllAndClear();
        expect(results).to.deep.equal([{ status: "fulfilled", value: 7 }]);
        expect(routed).to.equal(false);
    });

    it("routes the original rejection once and preserves it in the drain", async function () {
        const failure = new Error("observed operation failed");
        const routed: unknown[] = [];
        DetachedPromises.observe(Promise.reject(failure), (error) => {
            routed.push(error);
        });
        const results = await DetachedPromises.awaitAllAndClear();
        expect(routed.length).to.equal(1);
        expect(routed[0]).to.equal(failure);
        expect(results.length).to.equal(1);
        expect(results[0].status).to.equal("rejected");
        if (results[0].status === "rejected")
            expect(results[0].reason).to.equal(failure);
        expect(DetachedPromises.size()).to.equal(0);
    });
});

describe("DetachedPromises.observeFatal", function () {
    // the runner's own listeners would fail the test on the staged rejection
    let restoreListeners: () => void;
    let unhandled: unknown[];

    beforeEach(function () {
        const listeners = process.listeners("unhandledRejection");
        process.removeAllListeners("unhandledRejection");
        unhandled = [];
        process.on("unhandledRejection", (error) => unhandled.push(error));
        restoreListeners = () => {
            process.removeAllListeners("unhandledRejection");
            for (const listener of listeners)
                process.on("unhandledRejection", listener);
        };
    });

    afterEach(async function () {
        await DetachedPromises.awaitAllAndClear();
        restoreListeners();
    });

    // unhandled rejections are reported between two turns of the event loop
    const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 0));

    it("a failure of the work is an unhandled rejection", async function () {
        const failure = new Error("fatal work failed");
        DetachedPromises.observeFatal(Promise.reject(failure));
        await nextTurn();
        expect(unhandled).to.deep.equal([failure]);
    });

    it("work a disposing root adopted before it failed → its failure goes to the disposal only", async function () {
        const failure = new Error("read cut by the disposal");
        let fail!: (error: Error) => void;
        DetachedPromises.observeFatal(
            new Promise<void>((_resolve, reject) => {
                fail = reject;
            })
        );
        const settled: unknown[] = [];
        DetachedPromises.adoptPending((error) => settled.push(error));
        fail(failure);
        await nextTurn();
        expect(settled).to.deep.equal([failure]);
        expect(unhandled).to.deep.equal([]);
    });
});
