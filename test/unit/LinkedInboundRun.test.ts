import { getLinkedInboundRun } from "@/rpc/network/services/spectate/SpectateService";
import { Codec, Type } from "@/utils";
import { hash, linkedMessageBlocks, messageBlock } from "@test/factory";
import { expect } from "chai";
import { ethers } from "ethers";

// The served inbound run of a fork: it must link by hash from the fork
// genesis's inbound head up to the final point's inbound head.
describe("Unit: getLinkedInboundRun", function () {
    it("both inbound heads equal → an empty run, whatever was served", function () {
        const lower = hash();

        const run = getLinkedInboundRun(
            linkedMessageBlocks(2, lower),
            lower,
            lower
        );

        expect(run).to.deep.equal([]);
    });

    it("a run linked from the lower head that passes the upper head → only the blocks up to the upper head", function () {
        const lower = hash();
        const served = linkedMessageBlocks(3, lower);
        const upper = ethers.keccak256(
            Codec.encode(served[1], Type.MessageBlock)
        );

        const run = getLinkedInboundRun(served, lower, upper);

        expect(run).to.deep.equal([served[0], served[1]]);
    });

    it("a run whose first block names another block below it → unlinked at the lower end, undefined", function () {
        const lower = hash();
        const served = linkedMessageBlocks(2, hash());
        const upper = ethers.keccak256(
            Codec.encode(served[1], Type.MessageBlock)
        );

        expect(getLinkedInboundRun(served, lower, upper)).to.equal(undefined);
    });

    it("a run linked from the lower head that never reaches the upper head → unlinked at the upper end, undefined", function () {
        const lower = hash();
        const served = linkedMessageBlocks(2, lower);

        expect(getLinkedInboundRun(served, lower, hash())).to.equal(undefined);
    });

    it("a run with a block that does not link to the one before it, below the upper head → undefined", function () {
        const lower = hash();
        const [first] = linkedMessageBlocks(1, lower);
        const unlinked = messageBlock({ previousBlockHash: hash() });
        const upper = ethers.keccak256(
            Codec.encode(unlinked, Type.MessageBlock)
        );

        expect(getLinkedInboundRun([first, unlinked], lower, upper)).to.equal(
            undefined
        );
    });

    it("no run served while the inbound heads differ → missing, undefined", function () {
        expect(getLinkedInboundRun([], hash(), hash())).to.equal(undefined);
    });
});
