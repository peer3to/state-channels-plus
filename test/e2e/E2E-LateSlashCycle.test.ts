import { Codec, Type } from "@/utils";
import {
    readChainAnchor,
    readOutboundExits,
    stageLateSlashBehindDelayedReduce,
    stageLateSlashCycle
} from "@test/fixtures/LateSlashCycleStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ZeroHash } from "ethers";

describe("E2E: late slash, full cycle", function () {
    it("a slash recorded after the kill period starts a dispute of the successor before its adoption: two honest peers upload at once, the adoption is refused, the next reduction removes the slashed peer, its adoption pays the exits of both reductions, and no further dispute follows", async function () {
        const h = TestSession.getHarness();
        const { forkId, successor, uploads, ...cycle } =
            await stageLateSlashCycle(h);
        const [leaver, slashed] = [h.getPeer(1), h.getPeer(2)];
        const honest = [h.getPeer(0), h.getPeer(3)];

        // both honest uploads count the retained slash and both land
        expect(uploads.map(({ revert }) => revert)).to.deep.equal([null, null]);
        for (const { encodedDispute } of uploads) {
            const { input } = Codec.decode(encodedDispute, Type.Dispute);
            expect(input.forkId).to.equal(successor);
            expect(input.onChainSlashes).to.deep.equal([slashed.address]);
        }

        // the chain stays on the first fork: nobody is paid yet
        expect(cycle.adoptionRefusal).to.not.equal(null);
        expect(cycle.anchorAfterRefusal.forkId).to.equal(forkId);
        expect(cycle.anchorAfterRefusal.participants).to.include.members([
            leaver.address,
            slashed.address
        ]);
        expect(cycle.anchorAfterRefusal.withdrawn).to.equal(0n);

        const final = await cycle.reduceAgain();
        await waitFor(
            async () => (await readChainAnchor(h)).forkId === final,
            h.event.protocolEventTimeoutMs()
        );
        const settled = await readChainAnchor(h);
        expect(settled.participants).to.have.members(
            honest.map(({ address }) => address)
        );
        for (const peer of honest)
            await waitFor(
                async () =>
                    (await h.control(peer).query.getForkId().request()) ===
                    final,
                h.event.protocolEventTimeoutMs()
            );
        const exits = await readOutboundExits(h, honest[0]);
        expect(exits.map(({ participant }) => participant)).to.have.members([
            leaver.address,
            slashed.address
        ]);
        expect(settled.withdrawn).to.equal(
            exits.reduce((sum, { amount }) => sum + amount, 0n)
        );
        expect(settled.withdrawn > 0n).to.equal(true);

        // it stops: the slashed peer is out, so no install disputes again
        for (const peer of honest)
            await h.rpcStub.waitUntilDisputeMutexIdle(peer.index);
        await TestSession.settleDetached();
        expect(await h.query.killPeriod(final)).to.include({
            windowExists: false
        });
        for (const peer of honest)
            expect(
                await h.control(peer).query.didIDispute(final).request()
            ).to.equal(false);
    });

    it("every reduction of the first window is held after its local install while a slash recorded after the kill period is retained → the first honest peer on the successor uploads one dispute of it before that reduction is on chain, and the other honest peer, which installs the disputed successor, uploads none; released, the reduction lands alone and the chain adopts nothing; the next reduction removes the slashed peer and its adoption pays the exits of both reductions; the delayed reduction's event causes no further upload and no dispute of the final fork", async function () {
        const h = TestSession.getHarness();
        const { forkId, successor, ...cycle } =
            await stageLateSlashBehindDelayedReduce(h);
        const [leaver, slashed] = [h.getPeer(1), h.getPeer(2)];
        const honest = [h.getPeer(0), h.getPeer(3)];
        const expectOneUpload = async () => {
            const [first, second] = await cycle.uploads();
            expect(second).to.deep.equal([]);
            expect(first).to.have.length(1);
            const { input } = Codec.decode(
                first[0].encodedDispute,
                Type.Dispute
            );
            expect(first[0].revert).to.equal(null);
            expect(input.forkId).to.equal(successor);
            expect(input.onChainSlashes).to.deep.equal([slashed.address]);
        };

        // the successor is disputed while the chain holds no reduction of
        // the first window
        await expectOneUpload();
        expect(await h.query.reducedForkOnChain(forkId)).to.equal(ZeroHash);
        expect((await readChainAnchor(h)).forkId).to.equal(forkId);
        expect(await h.query.killPeriod(successor)).to.include({
            windowExists: true
        });

        await cycle.releaseReduce();
        await waitFor(
            async () =>
                (await h.query.reducedForkOnChain(forkId)) === successor,
            h.event.protocolEventTimeoutMs()
        );
        await waitFor(
            async () => (await h.query.killPeriod(successor)).isExpired,
            h.event.protocolEventTimeoutMs() * 2
        );
        // the reduction landed alone: a disputed successor is not adopted,
        // so nobody is paid yet
        const anchorBefore = await readChainAnchor(h);
        expect(anchorBefore.forkId).to.equal(forkId);
        expect(anchorBefore.participants).to.include.members([
            leaver.address,
            slashed.address
        ]);
        expect(anchorBefore.withdrawn).to.equal(0n);

        const final = await cycle.reduceAgain();
        expect(final).to.not.equal(successor);
        await waitFor(
            async () => (await readChainAnchor(h)).forkId === final,
            h.event.protocolEventTimeoutMs()
        );
        const settled = await readChainAnchor(h);
        expect(settled.participants).to.have.members(
            honest.map(({ address }) => address)
        );
        for (const peer of honest)
            await waitFor(
                async () =>
                    (await h.control(peer).query.getForkId().request()) ===
                    final,
                h.event.protocolEventTimeoutMs()
            );
        const exits = await readOutboundExits(h, honest[0]);
        expect(exits.map(({ participant }) => participant)).to.have.members([
            leaver.address,
            slashed.address
        ]);
        expect(settled.withdrawn).to.equal(
            exits.reduce((sum, { amount }) => sum + amount, 0n)
        );
        expect(settled.withdrawn > 0n).to.equal(true);

        // it stops: the delayed reduction's event started no further
        // upload, and the final fork is neither disputed nor frozen
        for (const peer of honest)
            await h.rpcStub.waitUntilDisputeMutexIdle(peer.index);
        await TestSession.settleDetached();
        await expectOneUpload();
        expect(await h.query.killPeriod(final)).to.include({
            windowExists: false
        });
        for (const peer of honest)
            expect(
                await h.execOnHost(
                    peer,
                    (sm, args) => ({
                        disputed: sm.storage.disputes.didIDispute(args.final),
                        isFrozen: sm.stateProof.isFrozen(args.final)
                    }),
                    { final }
                )
            ).to.deep.equal({ disputed: false, isFrozen: false });
    });
});
