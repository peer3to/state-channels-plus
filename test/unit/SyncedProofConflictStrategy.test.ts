import { Status } from "@/types";
import { Codec, Type } from "@/utils";
import {
    craftCoSignedBlock,
    craftCoSignedConflict,
    doubleSignProofHashes
} from "@test/fixtures/DoubleSignStaging";
import { keepFinalPointThrough } from "@test/fixtures/ProofOwnerStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// syncedProofConflictDetected is the deviation hook a sync calls when a
// served proof conflicts with this peer's record. Each pipeline is driven
// through the validation probe with real signed blocks: a block this peer
// holds and a conflicting one other signers of it signed again.
describe("Unit: syncedProofConflictDetected", function () {
    describe("live", function () {
        it("a pair whose two other signers signed both blocks → one BlockDoubleSign proof per signer over the held and the received block, the fork is disputed", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            // the conflict height stays in the tail, held by the observer
            await keepFinalPointThrough(h, observer.index, -1);
            const conflict = await craftCoSignedConflict(h, observer, {
                forkId,
                height: 1
            });
            const control = h.control(observer);
            await control.stub.recordDisputeRequests().request();

            const outcome = await control.validation
                .probeSyncedProofConflict("live", {
                    heldHash: conflict.storedHash,
                    encodedReceived: conflict.encoded,
                    isOwnHistoryKilled: false
                })
                .request();

            expect(outcome).to.deep.equal({ result: "DISPUTE" });
            expect(
                await control.stub.restoreRecordedDisputeRequests().request()
            ).to.deep.equal([forkId]);
            expect(
                await doubleSignProofHashes(h, observer, [
                    conflict.author,
                    conflict.coSigner
                ])
            ).to.deep.equal({
                [conflict.author]: [[conflict.storedHash, conflict.hash]],
                [conflict.coSigner]: [[conflict.storedHash, conflict.hash]]
            });
        });

        it("no pair, no proof of conflicting final histories and the own history stands → SUCCESS: no proof, no dispute", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const control = h.control(observer);
            await control.stub.recordDisputeRequests().request();

            const outcome = await control.validation
                .probeSyncedProofConflict("live", {
                    isOwnHistoryKilled: false
                })
                .request();

            expect(outcome).to.deep.equal({ result: "SUCCESS" });
            expect(
                await control.stub.restoreRecordedDisputeRequests().request()
            ).to.deep.equal([]);
            expect(await control.query.getStatus().request()).to.equal(
                Status.PARTICIPATING
            );
        });

        it("a pair whose only common signer is this peer and the own history stands → SUCCESS: nobody to prove against, no dispute", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            await keepFinalPointThrough(h, observer.index, -1);
            const stored = (await h
                .control(observer)
                .query.getBlockByHeight(forkId, 1)
                .request())!;
            // signed by the observer alone: it signed the held block too
            const received = await craftCoSignedBlock(h, {
                forkId,
                height: 1,
                author: observer.address,
                coSigners: []
            });
            // premise: a different block at the held height
            expect(String(received.hash)).to.not.equal(String(stored.hash));
            const control = h.control(observer);
            await control.stub.recordDisputeRequests().request();

            const outcome = await control.validation
                .probeSyncedProofConflict("live", {
                    heldHash: String(stored.hash),
                    encodedReceived: Codec.encode(
                        received.blockConfirmationStruct,
                        Type.BlockConfirmation
                    ) as string,
                    isOwnHistoryKilled: false
                })
                .request();

            expect(outcome).to.deep.equal({ result: "SUCCESS" });
            expect(
                await control.stub.restoreRecordedDisputeRequests().request()
            ).to.deep.equal([]);
            expect(
                await doubleSignProofHashes(h, observer, [observer.address])
            ).to.deep.equal({ [observer.address]: [] });
        });

        it("no pair and the own history killed → the fork is disputed without a double-sign proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            const control = h.control(observer);
            await control.stub.recordDisputeRequests().request();

            const outcome = await control.validation
                .probeSyncedProofConflict("live", {
                    isOwnHistoryKilled: true
                })
                .request();

            expect(outcome).to.deep.equal({ result: "DISPUTE" });
            expect(
                await control.stub.restoreRecordedDisputeRequests().request()
            ).to.deep.equal([forkId]);
        });
    });

    describe("spectating", function () {
        it("a committed participant → the live handling: double-sign proofs, the fork is disputed, and it stays in the channel", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            await keepFinalPointThrough(h, observer.index, -1);
            const conflict = await craftCoSignedConflict(h, observer, {
                forkId,
                height: 1
            });
            const control = h.control(observer);
            await control.stub.recordDisputeRequests().request();

            const outcome = await control.validation
                .probeSyncedProofConflict("spectating", {
                    heldHash: conflict.storedHash,
                    encodedReceived: conflict.encoded,
                    isOwnHistoryKilled: false
                })
                .request();

            expect(outcome).to.deep.equal({ result: "DISPUTE" });
            expect(
                await control.stub.restoreRecordedDisputeRequests().request()
            ).to.deep.equal([forkId]);
            expect(
                await doubleSignProofHashes(h, observer, [conflict.author])
            ).to.deep.equal({
                [conflict.author]: [[conflict.storedHash, conflict.hash]]
            });
            expect(await control.query.getStatus().request()).to.equal(
                Status.PARTICIPATING
            );
        });

        it("a spectator, even with no pair and its own history standing → it aborts: no dispute, it leaves the channel", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const spectator = h.getPeer(
                (await h.join.addSpectatorWait()).index
            );
            const control = h.control(spectator);
            await control.stub.recordDisputeRequests().request();
            await control.stub.stubHoldNextAbort().request();

            const outcome = await control.validation
                .probeSyncedProofConflict("spectating", {
                    isOwnHistoryKilled: false
                })
                .request();

            expect(outcome).to.deep.equal({ result: "DISPUTE" });
            expect(await control.stub.isAbortHeld().request()).to.equal(true);
            expect(
                await control.stub.restoreRecordedDisputeRequests().request()
            ).to.deep.equal([]);
            await control.stub.releaseHeldAbort().request();
            await h.event.waitForPeers("onAbort", [spectator.index], 1);
        });
    });

    describe("pipelines that never judge a synced proof", function () {
        it("dispute replay → throws: it judges a posted proof, never a synced one", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);

            const outcome = await h
                .control(h.getPeer(0))
                .validation.probeSyncedProofConflict("dispute", {
                    isOwnHistoryKilled: true
                })
                .request();

            expect(outcome).to.deep.equal({
                threw: "DisputeValidationStrategy - syncedProofConflictDetected should not be called"
            });
        });

        it("a chain-committed block → throws: it is judged alone, never through a synced proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);

            const outcome = await h
                .control(h.getPeer(0))
                .validation.probeSyncedProofConflict("calldata", {
                    isOwnHistoryKilled: true
                })
                .request();

            expect(outcome).to.deep.equal({
                threw: "CalldataCommittedStrategy - syncedProofConflictDetected should not be called"
            });
        });
    });
});
