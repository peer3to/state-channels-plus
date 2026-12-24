import { hash as randomHash } from "../factory";
import {
    runPostCheckAt,
    runPostTaskAcrossForkCleanup,
    stageHeldPostTasks
} from "@test/fixtures/DelayedCalldataStaging";
import { missingBlockHeights } from "@test/fixtures/MilestoneSyncStaging";
import {
    postAnchor,
    stageFinalityFromNextBlock
} from "@test/fixtures/ProofOwnerStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// maybePostBlockOnChain is called directly on the author, so the decision
// (post or stand down) is observed without waiting out agreementTime.

describe("Unit: CalldataPostingService", function () {
    describe("maybePostBlockOnChain", function () {
        it("every participant signed the block → nothing posted on-chain", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const forkId = h.activeForkId!;
            await h.assert.sync.peersInSyncWait();
            h.event.resetEventSpies();

            // the tip: blocks below the final point are pruned
            const block = await h
                .control(h.getPeer(0))
                .query.getBlockByHeight(forkId, 2)
                .request();
            const author = h.peers.find((p) => p.address === block!.author)!;
            const signed = await h
                .control(author)
                .query.didEveryoneSignBlockAt(forkId, 2)
                .request();
            expect(signed, "block 2 is fully signed").to.equal(true);

            await h.execOnHost(
                author,
                async (sm, args) => {
                    sm.calldataPostingService.maybePostBlockOnChain(
                        args.blockHash
                    );
                    return true;
                },
                { blockHash: block!.hash }
            );

            h.assert.calldata.noCalldataPosted();
            expect(
                await h
                    .control(author)
                    .query.getBlockCalldataTimestamp(forkId, 2, author.address)
                    .request()
            ).to.equal(null);
        });

        it("hash of a block this peer does not store → no-op", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            await h.assert.sync.peersInSyncWait();
            h.event.resetEventSpies();

            await h.execOnHost(
                h.getPeer(0),
                async (sm, args) => {
                    sm.calldataPostingService.maybePostBlockOnChain(
                        args.blockHash
                    );
                    return true;
                },
                { blockHash: randomHash() }
            );

            h.assert.calldata.noCalldataPosted();
        });

        it("an expired calldata receipt is handled before detached collection", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const { leader, authored } =
                await h.transition.authorNextBlockOffWireWait();
            await h.control(leader).stub.stubExpireCalldataPost().request();
            await h
                .control(leader)
                .stub.restoreSuppressMaybePostBlockOnChain()
                .request();
            try {
                await h.execOnHost(
                    leader,
                    async (sm, args) => {
                        sm.calldataPostingService.maybePostBlockOnChain(
                            args.blockHash
                        );
                        return true;
                    },
                    { blockHash: authored.hash }
                );
                expect(
                    (await h.quiesceHosts()).map((error) => error.message)
                ).to.deep.equal([]);
                expect(
                    await h
                        .control(leader)
                        .query.getBlockCalldataTimestamp(
                            h.activeForkId!,
                            authored.height,
                            leader.address
                        )
                        .request()
                ).to.equal(null);
            } finally {
                await h.control(leader).stub.restoreCalldataPost().request();
            }
        });

        it("the delayed tasks of blocks that became final and were pruned, also below an adopted anchor → every task ends with no error and posts nothing", async function () {
            const h = TestSession.getHarness();
            const tasks = await stageHeldPostTasks(h);
            await h.transition.advanceState({
                count: 3,
                waitForFinalization: true
            });
            await postAnchor(h);
            const forkId = h.activeForkId!;
            expect(
                await missingBlockHeights(h, h.getPeer(0), forkId, 1, 3),
                "premise - only the final point is retained"
            ).to.deep.equal([1, 2]);
            h.event.resetEventSpies();

            expect(await tasks.runHeld()).to.deep.equal({
                ran: 3,
                errors: []
            });
            h.assert.calldata.noCalldataPosted();
        });

        it("the delayed task of a block made final by the next block's signatures alone → no error, nothing posted", async function () {
            const h = TestSession.getHarness();
            const { forkId, observerIndex, height } =
                await stageFinalityFromNextBlock(h);
            h.event.resetEventSpies();

            expect(
                await runPostCheckAt(h, observerIndex, forkId, height)
            ).to.equal(null);
            h.assert.calldata.noCalldataPosted();
        });

        it("the delayed task of an unfinalized block whose fork was left, and again once the fork was deleted → no missing-predecessor error, nothing posted", async function () {
            expect(
                await runPostTaskAcrossForkCleanup(TestSession.getHarness())
            ).to.deep.equal({
                isHeldAfterLeaving: true,
                afterLeaving: null,
                isHeldAfterCleanup: false,
                afterCleanup: null,
                startedPosts: 0
            });
        });

        it("a block nobody else signed → author posts its calldata on-chain", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const forkId = h.activeForkId!;

            // the block stays on the author's storage only, so it carries just
            // the author's signature
            const { leader, authored } =
                await h.transition.authorNextBlockOffWireWait();
            const blockHash = authored.hash;
            const blockHeight = authored.height;
            await h
                .control(leader)
                .stub.restoreSuppressMaybePostBlockOnChain()
                .request();
            h.event.resetEventSpies();

            const signed = await h
                .control(leader)
                .query.didEveryoneSignBlockAt(forkId, blockHeight)
                .request();
            expect(signed, "only the author signed").to.equal(false);

            await h.execOnHost(
                leader,
                async (sm, args) => {
                    sm.calldataPostingService.maybePostBlockOnChain(
                        args.blockHash
                    );
                    return true;
                },
                { blockHash }
            );

            await h.assert.calldata.calldataPosted();
        });
    });
});
